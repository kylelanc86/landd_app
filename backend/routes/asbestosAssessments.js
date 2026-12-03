const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const AsbestosAssessment = require('../models/assessmentTemplates/asbestos/AsbestosAssessment');
const Project = require('../models/Project');
const Client = require('../models/Client');
const ClientSuppliedJob = require('../models/ClientSuppliedJob');
const User = require('../models/User');
const { sendMail } = require('../services/mailer');
const {
  notifyAuthorisationRequesterOnApproval,
  getFrontendUrl,
} = require('../services/reportAuthorisationNotificationService');
const auth = require('../middleware/auth');
const checkPermission = require('../middleware/checkPermission');
const { getLegislationForReportTemplate } = require('../services/templateService');
const { buildContentDispositionAttachment } = require('../utils/contentDisposition');
const {
  readRevisionRequest,
  archiveSupersededPdf,
  rollbackArchive,
  sendRevisionError,
  notifyEmployeeRevision,
  REPORT_LABELS,
} = require('../services/reportRevisionService');
const {
  buildAsbestosAssessmentFilename,
  buildLDChainOfCustodyFilename,
  buildFibreIDFilename,
  toReportReference,
  isPlaceholderReportReference,
} = require('../utils/reportFilenames');
const {
  healReferredFlags,
  labSampleRefSet,
  samplesHaveBeenSent,
  noteLabAnalysisProgress,
  stampLabSamples,
  applyLabSampleSetChange,
  primaryLabSamples,
} = require('../utils/asbestosAssessmentItems');
const { mapPhotoArrow, applyArrowUpdates } = require('../utils/photoArrows');

/** Clear persisted PDF fields when assessment content changes so the UI shows Generate instead of Download. */
function clearAssessmentPdfFields(doc) {
  const pdfFields = ['pdfBuffer', 'pdfReadyAt', 'pdfFilename'];
  pdfFields.forEach((field) => {
    doc[field] = undefined;
    doc.markModified(field);
  });
}

/** Strip base64 photo payloads from plain assessment items (for ?omitPhotoData=1). */
function stripItemPhotoBinaryFromPlainItems(items) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (Array.isArray(item.photographs)) {
      item.photographs.forEach((p) => {
        if (p && typeof p === 'object') {
          delete p.data;
          delete p.fullResolutionData;
        }
      });
    }
    if (Array.isArray(item.referredLocations)) {
      for (const loc of item.referredLocations) {
        if (Array.isArray(loc.photographs)) {
          loc.photographs.forEach((p) => {
            if (p && typeof p === 'object') {
              delete p.data;
              delete p.fullResolutionData;
            }
          });
        }
      }
    }
  }
}

function sanitizePlanAppendixList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const sitePlanFile =
        typeof entry.sitePlanFile === 'string' && entry.sitePlanFile.trim()
          ? entry.sitePlanFile.trim()
          : null;
      if (!sitePlanFile) return null;
      const legend = Array.isArray(entry.sitePlanLegend)
        ? entry.sitePlanLegend
            .filter((e) => e && e.color)
            .map((e) => ({
              color: String(e.color || '').trim(),
              description: typeof e.description === 'string' ? e.description.trim() : '',
            }))
        : [];
      return {
        sitePlan: true,
        sitePlanFile,
        sitePlanSource: ['uploaded', 'drawn'].includes(entry.sitePlanSource)
          ? entry.sitePlanSource
          : 'drawn',
        sitePlanLegend: legend,
        sitePlanLegendTitle:
          typeof entry.sitePlanLegendTitle === 'string' && entry.sitePlanLegendTitle.trim()
            ? entry.sitePlanLegendTitle.trim()
            : 'Key',
        sitePlanFigureTitle:
          typeof entry.sitePlanFigureTitle === 'string' && entry.sitePlanFigureTitle.trim()
            ? entry.sitePlanFigureTitle.trim()
            : null,
      };
    })
    .filter(Boolean);
}

/** Keep legacy single sitePlan* fields in sync with the first appendix entry. */
function syncLegacySitePlanFieldsFromAppendices(updateData, appendices) {
  if (!appendices || appendices.length === 0) {
    updateData.sitePlan = false;
    updateData.sitePlanFile = null;
    updateData.sitePlanSource = null;
    updateData.sitePlanLegend = [];
    updateData.sitePlanLegendTitle = null;
    updateData.sitePlanFigureTitle = null;
    return;
  }
  const first = appendices[0];
  updateData.sitePlan = true;
  updateData.sitePlanFile = first.sitePlanFile;
  updateData.sitePlanSource = first.sitePlanSource;
  updateData.sitePlanLegend = first.sitePlanLegend;
  updateData.sitePlanLegendTitle = first.sitePlanLegendTitle;
  updateData.sitePlanFigureTitle = first.sitePlanFigureTitle;
}

/** Strip large plan image payloads; keep counts for UI badges. */
function applyOmitPlanFilesToPlain(plain) {
  if (!plain || typeof plain !== 'object') return;
  plain.sitePlanAppendixFileCount = Array.isArray(plain.sitePlanAppendices)
    ? plain.sitePlanAppendices.filter((p) => p && p.sitePlanFile).length
    : (plain.sitePlanFile ? 1 : 0);
  plain.leadSitePlanAppendixFileCount = Array.isArray(plain.leadSitePlanAppendices)
    ? plain.leadSitePlanAppendices.filter((p) => p && p.sitePlanFile).length
    : 0;
  plain.leadAssessmentPlanAppendixFileCount = Array.isArray(plain.leadAssessmentPlanAppendices)
    ? plain.leadAssessmentPlanAppendices.filter((p) => p && p.sitePlanFile).length
    : 0;
  if (plain.sitePlanFile) delete plain.sitePlanFile;
  if (Array.isArray(plain.sitePlanAppendices)) {
    plain.sitePlanAppendices.forEach((p) => {
      if (p && typeof p === 'object') delete p.sitePlanFile;
    });
  }
  if (Array.isArray(plain.leadSitePlanAppendices)) {
    plain.leadSitePlanAppendices.forEach((p) => {
      if (p && typeof p === 'object') delete p.sitePlanFile;
    });
  }
  if (Array.isArray(plain.leadAssessmentPlanAppendices)) {
    plain.leadAssessmentPlanAppendices.forEach((p) => {
      if (p && typeof p === 'object') delete p.sitePlanFile;
    });
  }
}

/** Omit fibre PDF string; preserve whether one exists (for UI). */
function applyOmitFibreReportToPlain(plain, jobDoc) {
  if (!plain || typeof plain !== 'object') return;
  const raw = jobDoc.fibreAnalysisReport;
  plain.hasFibreAnalysisReport =
    typeof raw === 'string' && raw.trim().length > 0;
  delete plain.fibreAnalysisReport;
}

// Exclude soft-deleted assessments from list queries
const notDeletedAssessmentFilter = {
  $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
};

function isAssessmentReportAuthorised(job) {
  const authorisedBy = job?.reportAuthorisedBy;
  return authorisedBy != null && String(authorisedBy).trim() !== '';
}

function isFibreIdReportAuthorised(job) {
  const approvedBy = job?.reportApprovedBy;
  return approvedBy != null && String(approvedBy).trim() !== '';
}

/** Samples submitted to the lab: the assessment report depends on the authorised L&D analysis. */
function assessmentDependsOnLdSuppliedJob(job) {
  if (!job) return false;
  const jobType = job.jobType || 'asbestos-assessment';
  if (jobType !== 'asbestos-assessment' && jobType !== 'residential-asbestos') return false;
  if (job.noSamplesCollected === true) return false;
  return job.samplesReceivedDate != null || (job.labSamplesStatus != null && job.labSamplesStatus !== '');
}

async function fibreAnalysisReportIsAttached(assessmentId) {
  if (!assessmentId) return false;
  const found = await AsbestosAssessment.exists({
    _id: assessmentId,
    fibreAnalysisReport: { $type: 'string', $gt: '' },
  });
  return !!found;
}

/** Null when the assessment report may move on to finalise, PDF review, authorisation, or close. */
async function ldSuppliedSignOffError(job) {
  if (!assessmentDependsOnLdSuppliedJob(job)) return null;
  if (!isFibreIdReportAuthorised(job)) {
    return 'The L&D supplied job must be authorised before this assessment report can be finalised, reviewed, sent for authorisation, or closed.';
  }
  const attached = await fibreAnalysisReportIsAttached(job._id);
  if (!attached) {
    return 'The L&D supplied analysis report must be attached before this assessment report can be finalised, reviewed, sent for authorisation, or closed.';
  }
  return null;
}

/** Workflow order. Generic updates may move forward only, so lab saves cannot reopen an authorised assessment. */
const ASSESSMENT_STATUS_RANK = {
  'in-progress': 0,
  'site-works-complete': 1,
  'samples-with-lab': 2,
  'sample-analysis-complete': 3,
  'report-ready-for-review': 4,
  complete: 5,
};

function assessmentStatusRank(status) {
  return Object.prototype.hasOwnProperty.call(ASSESSMENT_STATUS_RANK, status)
    ? ASSESSMENT_STATUS_RANK[status]
    : -1;
}

/** Closed asbestos/residential surveys stay on Project Reports and are view-only. */
function isClosedSurveyAssessment(job) {
  if (!job || job.archived !== true) return false;
  const jobType = job.jobType || 'asbestos-assessment';
  if (jobType !== 'asbestos-assessment' && jobType !== 'residential-asbestos') {
    return false;
  }
  return isAssessmentReportAuthorised(job);
}

const CLOSED_ASSESSMENT_WRITE_EXEMPT = new Set([
  'unlock',
  'revise-report',
  'archive',
  'restore',
  'report-viewed',
]);

/** Top-level fields for assessment tables. Excludes items, photos, site plans, and PDF blobs. */
const ASSESSMENT_SUMMARY_SELECT =
  'jobType projectId assessmentDate status LAA state secondaryHeader intrusiveness reportApprovedBy reportAuthorisedBy authorisationRequestedBy reportViewedAt reportIssueDate noSamplesCollected samplesReceivedDate labSamplesStatus analysisDueDate turnaroundTime pdfReadyAt pdfFilename updatedAt';

const ASSESSMENT_SUMMARY_PROJECT = {
  jobType: 1,
  projectId: 1,
  assessmentDate: 1,
  status: 1,
  LAA: 1,
  state: 1,
  secondaryHeader: 1,
  intrusiveness: 1,
  reportApprovedBy: 1,
  reportAuthorisedBy: 1,
  authorisationRequestedBy: 1,
  reportViewedAt: 1,
  reportIssueDate: 1,
  noSamplesCollected: 1,
  samplesReceivedDate: 1,
  labSamplesStatus: 1,
  analysisDueDate: 1,
  turnaroundTime: 1,
  pdfReadyAt: 1,
  pdfFilename: 1,
  updatedAt: 1,
};

/** Distinct sampled item references, excluding visually assessed rows. */
function uniqueSampledItemCountExpression() {
  const visuallyAssessed = [
    'Visually Assessed as Asbestos',
    'Visually Assessed as Non-Asbestos',
    'Visually Assessed as Non-asbestos',
  ];
  return {
    $size: {
      $setUnion: [
        {
          $map: {
            input: {
              $filter: {
                input: { $ifNull: ['$items', []] },
                as: 'item',
                cond: {
                  $let: {
                    vars: {
                      ref: {
                        $trim: {
                          input: {
                            $convert: {
                              input: { $ifNull: ['$$item.sampleReference', ''] },
                              to: 'string',
                              onError: '',
                              onNull: '',
                            },
                          },
                        },
                      },
                    },
                    in: {
                      $and: [
                        { $gt: [{ $strLenCP: '$$ref' }, 0] },
                        {
                          $not: {
                            $in: [
                              { $ifNull: ['$$item.asbestosContent', ''] },
                              visuallyAssessed,
                            ],
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
            as: 'item',
            in: {
              $trim: {
                input: {
                  $convert: {
                    input: { $ifNull: ['$$item.sampleReference', ''] },
                    to: 'string',
                    onError: '',
                    onNull: '',
                  },
                },
              },
            },
          },
        },
        [],
      ],
    },
  };
}

async function attachProjectClientSummary(jobs) {
  const projectIds = [];
  const seenProjects = new Set();
  for (const job of jobs) {
    const rawId = job?.projectId && job.projectId._id ? job.projectId._id : job?.projectId;
    if (!rawId) continue;
    const key = String(rawId);
    if (seenProjects.has(key)) continue;
    seenProjects.add(key);
    projectIds.push(rawId);
  }

  const projects = projectIds.length
    ? await Project.find({ _id: { $in: projectIds } }).select('projectID name client workOrder').lean()
    : [];

  const clientIds = [];
  const seenClients = new Set();
  for (const project of projects) {
    if (!project.client) continue;
    const key = String(project.client);
    if (seenClients.has(key)) continue;
    seenClients.add(key);
    clientIds.push(project.client);
  }

  const clients = clientIds.length
    ? await Client.find({ _id: { $in: clientIds } }).select('name').lean()
    : [];
  const clientById = new Map(clients.map((client) => [String(client._id), client]));
  const projectById = new Map(
    projects.map((project) => {
      const client = project.client ? clientById.get(String(project.client)) : null;
      return [
        String(project._id),
        {
          _id: project._id,
          projectID: project.projectID,
          name: project.name,
          workOrder: project.workOrder,
          client: client ? { _id: client._id, name: client.name } : null,
        },
      ];
    }),
  );

  return jobs.map((job) => {
    const rawId = job?.projectId && job.projectId._id ? job.projectId._id : job?.projectId;
    return {
      ...job,
      projectId: rawId ? projectById.get(String(rawId)) || null : null,
    };
  });
}

const RESIDENTIAL_TABLE_INDEX = 'asbestosAssessment_residential_table';
const RESIDENTIAL_TABLE_SELECT = {
  jobType: 1,
  projectId: 1,
  assessmentDate: 1,
  status: 1,
  reportAuthorisedBy: 1,
  archived: 1,
  deletedAt: 1,
  pdfReadyAt: 1,
  pdfFilename: 1,
  authorisationRequestedBy: 1,
  noSamplesCollected: 1,
  samplesReceivedDate: 1,
  labSamplesStatus: 1,
  reportApprovedBy: 1,
  LAA: 1,
  state: 1,
  intrusiveness: 1,
};

function isOpenAssessmentRow(row) {
  if (row?.deletedAt) return false;
  if (row?.archived === true) {
    const authorised = row.reportAuthorisedBy;
    const notAuthorised = authorised == null || authorised === '';
    return row.status === 'report-ready-for-review' && notAuthorised;
  }
  return true;
}

/** Index-only residential rows. Avoids a collection scan and does not read item/photo bytes. */
async function loadResidentialTableSummary() {
  let rows;
  try {
    rows = await AsbestosAssessment.find({ jobType: 'residential-asbestos' })
      .select(RESIDENTIAL_TABLE_SELECT)
      .hint(RESIDENTIAL_TABLE_INDEX)
      .lean();
  } catch (err) {
    console.error('Residential table index hint failed, falling back to jobType query:', err.message);
    rows = await AsbestosAssessment.find({ jobType: 'residential-asbestos' })
      .select(RESIDENTIAL_TABLE_SELECT)
      .lean();
  }
  return attachProjectClientSummary((rows || []).filter(isOpenAssessmentRow));
}

const LD_TABLE_INDEX = 'asbestosAssessment_ld_table';
const LD_TABLE_SELECT = {
  jobType: 1,
  projectId: 1,
  samplesReceivedDate: 1,
  status: 1,
  labSamplesStatus: 1,
  analysisDueDate: 1,
  turnaroundTime: 1,
  reportApprovedBy: 1,
  reportAuthorisedBy: 1,
  reportViewedAt: 1,
  authorisationRequestedBy: 1,
  archived: 1,
  deletedAt: 1,
};

async function findCoveredByJobType(jobType, select, indexName) {
  try {
    return await AsbestosAssessment.find({ jobType }).select(select).hint(indexName).lean();
  } catch (err) {
    console.error(`${indexName} hint failed for ${jobType}, falling back:`, err.message);
    return AsbestosAssessment.find({ jobType }).select(select).lean();
  }
}

/** Index-only L&D rows. Sample counts are loaded by a later request. */
async function loadLdTableSummary() {
  const [standard, residential] = await Promise.all([
    findCoveredByJobType('asbestos-assessment', LD_TABLE_SELECT, LD_TABLE_INDEX),
    findCoveredByJobType('residential-asbestos', LD_TABLE_SELECT, LD_TABLE_INDEX),
  ]);
  const submitted = [...(standard || []), ...(residential || [])].filter((row) => {
    if (!row?.samplesReceivedDate) return false;
    return isOpenAssessmentRow(row);
  });
  const withReportIds = new Set();
  if (submitted.length > 0) {
    const withReport = await AsbestosAssessment.find({
      _id: { $in: submitted.map((row) => row._id) },
      fibreAnalysisReport: { $type: 'string', $gt: '' },
    })
      .select('_id')
      .lean();
    for (const row of withReport) withReportIds.add(String(row._id));
  }
  const flagged = submitted.map((row) => ({
    ...row,
    hasFibreAnalysisReport: withReportIds.has(String(row._id)),
  }));
  return attachProjectClientSummary(flagged);
}

const ASBESTOS_JOBS_TABLE_INDEX = 'asbestosAssessment_jobs_table';
const ASBESTOS_JOBS_TABLE_SELECT = {
  jobType: 1,
  projectId: 1,
  assessmentDate: 1,
  status: 1,
  LAA: 1,
  state: 1,
  secondaryHeader: 1,
  intrusiveness: 1,
  consultantId: 1,
  reportApprovedBy: 1,
  reportAuthorisedBy: 1,
  reportIssueDate: 1,
  reportViewedAt: 1,
  authorisationRequestedBy: 1,
  noSamplesCollected: 1,
  samplesReceivedDate: 1,
  labSamplesStatus: 1,
  analysisDueDate: 1,
  turnaroundTime: 1,
  pdfReadyAt: 1,
  pdfFilename: 1,
  updatedAt: 1,
  archived: 1,
  deletedAt: 1,
  _id: 1,
};

/**
 * Asbestos assessment jobs table. Covered by asbestosAssessment_jobs_table so photographs,
 * item bodies, and pdfBuffer are not read. Item rows are omitted; the table uses
 * samplesReceivedDate and labSamplesStatus for the lab column.
 */
let asbestosJobsTableIndexReady = false;

async function ensureAsbestosJobsTableIndex() {
  if (asbestosJobsTableIndexReady) return;
  await AsbestosAssessment.collection.createIndex(ASBESTOS_JOBS_TABLE_SELECT, {
    name: ASBESTOS_JOBS_TABLE_INDEX,
  });
  asbestosJobsTableIndexReady = true;
}

async function loadAsbestosJobsTable(projectIdQuery) {
  await ensureAsbestosJobsTableIndex();
  let rows;
  try {
    const [standard, legacy] = await Promise.all([
      AsbestosAssessment.find({ jobType: 'asbestos-assessment' })
        .select(ASBESTOS_JOBS_TABLE_SELECT)
        .hint(ASBESTOS_JOBS_TABLE_INDEX)
        .lean(),
      AsbestosAssessment.find({ jobType: null })
        .select(ASBESTOS_JOBS_TABLE_SELECT)
        .hint(ASBESTOS_JOBS_TABLE_INDEX)
        .lean(),
    ]);
    rows = [...(standard || []), ...(legacy || [])];
  } catch (err) {
    console.error(
      'Asbestos jobs table index hint failed, falling back to jobType query:',
      err.message,
    );
    rows = await AsbestosAssessment.find({ jobType: 'asbestos-assessment' })
      .select(ASBESTOS_JOBS_TABLE_SELECT)
      .lean();
  }

  const projectKey =
    projectIdQuery && mongoose.Types.ObjectId.isValid(String(projectIdQuery))
      ? String(projectIdQuery)
      : null;

  const open = (rows || []).filter((row) => {
    if (!isOpenAssessmentRow(row)) return false;
    if (!projectKey) return true;
    const raw = row.projectId && row.projectId._id ? row.projectId._id : row.projectId;
    return raw != null && String(raw) === projectKey;
  });

  return attachProjectClientSummary(open);
}

function parseObjectIds(rawIds) {
  const list = Array.isArray(rawIds) ? rawIds : [];
  return list
    .map((id) => String(id))
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .slice(0, 500)
    .map((id) => new mongoose.Types.ObjectId(id));
}

async function loadAssessmentSummary(filter, { includeSampleCount }) {
  const jobs = includeSampleCount
    ? await AsbestosAssessment.aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        {
          $project: {
            ...ASSESSMENT_SUMMARY_PROJECT,
            sampleCount: uniqueSampledItemCountExpression(),
          },
        },
      ])
    : await AsbestosAssessment.find(filter)
        .select(ASSESSMENT_SUMMARY_SELECT)
        .sort({ createdAt: -1 })
        .lean();
  return attachProjectClientSummary(jobs);
}

// GET /api/assessments - list all assessment jobs (populate project and assessor); excludes archived and soft-deleted
// Query param jobType: 'asbestos-assessment' | 'residential-asbestos' | 'lead-assessment' | 'ld-supplied'
// Query param list=1 - return minimal fields for table display (no full items, photos, blobs); faster and smaller payload
// Query param summary=1 - table rows only: project id/name/client, survey date, status, and other short root fields. Does not return items or photos.
// Query param samplesSubmitted=1 - with summary, only assessments whose samples were submitted to the lab, plus a sample count
// Query param projectId (ObjectId) - restrict to assessments for that project
router.get('/', async (req, res) => {
  try {
    // Exclude closed (archived) jobs unless reopened for editing after Project Reports → Revise
    const filterClauses = [
      {
        $or: [
          { archived: { $ne: true } },
          {
            archived: true,
            status: 'report-ready-for-review',
            $or: [
              { reportAuthorisedBy: null },
              { reportAuthorisedBy: { $exists: false } },
              { reportAuthorisedBy: '' },
            ],
          },
        ],
      },
      notDeletedAssessmentFilter,
    ];
    const { jobType, list, projectId: projectIdQuery } = req.query;
    const summary = req.query.summary === '1' || req.query.summary === 'true';
    const samplesSubmitted =
      req.query.samplesSubmitted === '1' || req.query.samplesSubmitted === 'true';
    if (projectIdQuery && mongoose.Types.ObjectId.isValid(String(projectIdQuery))) {
      filterClauses.push({ projectId: new mongoose.Types.ObjectId(String(projectIdQuery)) });
    }
    if (
      (list === '1' || list === 'true') &&
      jobType === 'asbestos-assessment' &&
      !samplesSubmitted
    ) {
      const jobs = await loadAsbestosJobsTable(projectIdQuery);
      return res.json(jobs);
    }
    if (summary && jobType === 'residential-asbestos' && !projectIdQuery && !samplesSubmitted) {
      const jobs = await loadResidentialTableSummary();
      return res.json(jobs);
    }
    if (summary && jobType === 'ld-supplied' && !projectIdQuery) {
      const jobs = await loadLdTableSummary();
      return res.json(jobs);
    }
    if (jobType === 'residential-asbestos') {
      const legacyJobTypeClause = {
        $or: [
          { jobType: 'asbestos-assessment' },
          { jobType: { $exists: false } },
          { jobType: null },
        ],
      };
      let includeLegacyOnResidentialProjects = false;
      if (projectIdQuery && mongoose.Types.ObjectId.isValid(String(projectIdQuery))) {
        const project = await Project.findById(projectIdQuery).select('categories').lean();
        includeLegacyOnResidentialProjects =
          Array.isArray(project?.categories) &&
          project.categories.includes('Residential Asbestos Assessment');
      } else {
        includeLegacyOnResidentialProjects = true;
      }
      if (includeLegacyOnResidentialProjects) {
        const residentialProjectIds =
          projectIdQuery && mongoose.Types.ObjectId.isValid(String(projectIdQuery))
            ? [new mongoose.Types.ObjectId(String(projectIdQuery))]
            : await Project.find({
                categories: 'Residential Asbestos Assessment',
              }).distinct('_id');
        filterClauses.push({
          $or: [
            { jobType: 'residential-asbestos' },
            {
              projectId: { $in: residentialProjectIds },
              ...legacyJobTypeClause,
            },
          ],
        });
      } else {
        filterClauses.push({ jobType: 'residential-asbestos' });
      }
    } else if (jobType === 'lead-assessment') {
      filterClauses.push({ jobType: 'lead-assessment' });
    } else if (jobType === 'ld-supplied') {
      filterClauses.push({
        jobType: { $in: ['asbestos-assessment', 'residential-asbestos'] },
      });
    } else if (jobType === 'asbestos-assessment') {
      // Include docs with jobType 'asbestos-assessment' or missing (legacy)
      filterClauses.push({
        $or: [
          { jobType: 'asbestos-assessment' },
          { jobType: { $exists: false } },
          { jobType: null },
        ],
      });
    }
    if (samplesSubmitted) {
      filterClauses.push({ samplesReceivedDate: { $type: 'date' } });
    }
    const filter = { $and: filterClauses };

    if (summary) {
      const jobs = await loadAssessmentSummary(filter, {
        includeSampleCount: samplesSubmitted,
      });
      return res.json(jobs);
    }

    if (list === '1' || list === 'true') {
      // Minimal payload for table lists: lean aggregation with only fields needed for display and row actions
      const pipeline = [
        { $match: filter },
        { $sort: { createdAt: -1 } },
        {
          $lookup: {
            from: 'projects',
            localField: 'projectId',
            foreignField: '_id',
            as: 'projectIdArr',
            pipeline: [{ $project: { projectID: 1, name: 1, client: 1, workOrder: 1 } }],
          },
        },
        { $unwind: { path: '$projectIdArr', preserveNullAndEmptyArrays: true } },
        {
          $lookup: {
            from: 'clients',
            localField: 'projectIdArr.client',
            foreignField: '_id',
            as: 'clientArr',
            pipeline: [{ $project: { name: 1, contact1Name: 1, contact1Email: 1, address: 1 } }],
          },
        },
        {
          $addFields: {
            projectId: {
              $cond: {
                if: { $eq: [{ $ifNull: ['$projectIdArr', null] }, null] },
                then: null,
                else: {
                  _id: '$projectIdArr._id',
                  projectID: '$projectIdArr.projectID',
                  name: '$projectIdArr.name',
                  workOrder: '$projectIdArr.workOrder',
                  client: { $arrayElemAt: ['$clientArr', 0] },
                },
              },
            },
          },
        },
        {
          $project: {
            _id: 1,
            jobType: 1,
            projectId: 1,
            assessmentDate: 1,
            status: 1,
            LAA: 1,
            state: 1,
            secondaryHeader: 1,
            assessmentType: 1,
            consultantId: 1,
            intrusiveness: 1,
            reportApprovedBy: 1,
            reportAuthorisedBy: 1,
            reportIssueDate: 1,
            reportViewedAt: 1,
            authorisationRequestedBy: 1,
            noSamplesCollected: 1,
            samplesReceivedDate: 1,
            labSamplesStatus: 1,
            analysisDueDate: 1,
            turnaroundTime: 1,
            pdfReadyAt: 1,
            pdfFilename: 1,
            updatedAt: 1,
            items: {
              $map: {
                input: { $ifNull: ['$items', []] },
                as: 'item',
                in: {
                  sampleReference: '$$item.sampleReference',
                  asbestosContent: '$$item.asbestosContent',
                  analysisData: {
                    $cond: {
                      if: { $ne: ['$$item.analysisData', null] },
                      then: { isAnalysed: '$$item.analysisData.isAnalysed' },
                      else: null,
                    },
                  },
                },
              },
            },
          },
        },
      ];
      const jobs = await AsbestosAssessment.aggregate(pipeline);
      return res.json(jobs);
    }

    const jobs = await AsbestosAssessment.find(filter)
      .select('-pdfBuffer')
      .sort({ createdAt: -1 })
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: {
          path: "client",
          select: "name contact1Name contact1Email address"
        }
      })
      .populate('assessorId');
    res.json(jobs);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch jobs', error: err.message });
  }
});

// POST /api/assessments - create new assessment job
router.post('/', async (req, res) => {
  try {
    // Assume req.user is set by auth middleware
    if (!req.user || !req.user._id) {
      return res.status(401).json({ message: 'Not authenticated' });
    }
    const { projectId, assessmentDate, LAA, state, secondaryHeader, jobType, intrusiveness, assessmentType, consultantId } = req.body;
    if (!projectId || !assessmentDate) {
      return res.status(400).json({ message: 'projectId and assessmentDate are required' });
    }
    const validJobType = jobType === 'residential-asbestos' ? 'residential-asbestos' : jobType === 'lead-assessment' ? 'lead-assessment' : 'asbestos-assessment';
    const validIntrusiveness = intrusiveness === 'intrusive' ? 'intrusive' : 'non-intrusive';
    const validState = state && ['ACT', 'NSW', 'Commonwealth'].includes(state) ? state : null;
    const validAssessmentTypes = Array.isArray(assessmentType) ? assessmentType.filter((t) => ['paint', 'paint-xrf', 'dust', 'soil'].includes(t)) : [];

    // Legislation snapshot at job creation (state-specific from report template) – skip for lead-assessment
    let legislation = [];
    if (validJobType !== 'lead-assessment') {
      try {
        const templateType = validJobType === 'residential-asbestos' ? 'residentialAsbestosAssessment' : 'asbestosAssessment';
        legislation = await getLegislationForReportTemplate(templateType, validState || 'ACT');
      } catch (err) {
        console.error('Error fetching legislation for assessment:', err);
      }
    }

    const jobPayload = {
      projectId,
      assessorId: req.user._id,
      assessmentDate,
      jobType: validJobType,
      state: validState,
      secondaryHeader: secondaryHeader || undefined,
      legislation,
    };
    if (validJobType === 'lead-assessment') {
      jobPayload.assessmentType = validAssessmentTypes;
      jobPayload.consultantId = consultantId || null;
    } else {
      jobPayload.LAA = LAA || null;
      jobPayload.intrusiveness = validIntrusiveness;
    }
    const job = new AsbestosAssessment(jobPayload);
    await job.save();
    const populatedJob = await AsbestosAssessment.findById(job._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: {
          path: "client",
          select: "name contact1Name contact1Email address"
        }
      })
      .populate('assessorId');
    res.status(201).json(populatedJob);
  } catch (err) {
    res.status(400).json({ message: 'Failed to create job', error: err.message });
  }
});

// POST /api/assessments/sample-counts - unique sampled-item counts after the table is shown
router.post('/sample-counts', async (req, res) => {
  try {
    const ids = parseObjectIds(req.body?.ids);
    if (ids.length === 0) return res.json([]);
    const rows = await AsbestosAssessment.aggregate([
      { $match: { _id: { $in: ids } } },
      {
        $project: {
          items: {
            $map: {
              input: { $ifNull: ['$items', []] },
              as: 'item',
              in: {
                _id: '$$item._id',
                sampleReference: '$$item.sampleReference',
                asbestosContent: '$$item.asbestosContent',
                isReferred: '$$item.isReferred',
                createdAt: '$$item.createdAt',
                analysisData: { isAnalysed: '$$item.analysisData.isAnalysed' },
              },
            },
          },
        },
      },
    ]);
    res.json(rows.map((row) => {
      const samples = primaryLabSamples(row.items || []);
      const analysedSampleCount = samples.filter(
        (sample) => sample.analysisData?.isAnalysed === true,
      ).length;
      return {
        _id: row._id,
        sampleCount: samples.length,
        analysedSampleCount,
      };
    }));
  } catch (err) {
    res.status(500).json({ message: 'Failed to count samples', error: err.message });
  }
});

// GET /api/assessments/:id - get single assessment job (populate project and assessor)
router.get('/:id', async (req, res) => {
  try {
    const qTrue = (v) => v === '1' || v === 'true';
    if (qTrue(req.query.header)) {
      const header = await AsbestosAssessment.findById(req.params.id)
        .select('projectId assessmentDate state LAA secondaryHeader intrusiveness status jobType')
        .lean();
      if (!header) return res.status(404).json({ message: 'Assessment job not found' });
      return res.json(header);
    }
    const omitPhotoData = qTrue(req.query.omitPhotoData);
    const omitPlanFiles = qTrue(req.query.omitPlanFiles);
    const omitFibreReport = qTrue(req.query.omitFibreReport);
    const omitItems = qTrue(req.query.omitItems);
    const itemsMaterialTypesRaw =
      req.query.itemsMaterialTypes != null
        ? String(req.query.itemsMaterialTypes).trim()
        : '';

    // Keep heavy plan/fibre blobs in the document when those flags are used so
    // applyOmitPlanFilesToPlain / applyOmitFibreReportToPlain still compute counts/flags correctly.
    const photoBlobExclusions =
      omitPhotoData &&
      ({
        'items.photograph': 0,
        'items.photographs.data': 0,
        'items.photographs.fullResolutionData': 0,
        'items.referredLocations.photographs.data': 0,
      });

    let jobQuery = AsbestosAssessment.findById(req.params.id);
    if (photoBlobExclusions) {
      jobQuery = jobQuery.select(photoBlobExclusions);
    }

    const job = await jobQuery
      .populate({
        path: "projectId",
        select: "projectID name client projectContact",
        populate: {
          path: "client",
          select: "name contact1Name contact1Email address invoiceEmail"
        }
      })
      .populate('assessorId')
      .populate('analyst', 'firstName lastName email')
      .populate('consultantId', 'firstName lastName email');
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    
    // Manually populate analysedBy for items (Mongoose doesn't support nested array population directly)
    if (job.items && job.items.length > 0) {
      const User = require('../models/User');
      const userIds = [];
      const itemMap = new Map();
      
      // Collect all user IDs that need to be populated
      job.items.forEach((item, index) => {
        if (item.analysedBy) {
          let userId;
          // Handle different types: ObjectId, string, or already populated object
          if (typeof item.analysedBy === 'object' && item.analysedBy._id) {
            // Already populated or has _id property
            if (item.analysedBy.firstName) {
              // Already populated, skip
              return;
            }
            userId = item.analysedBy._id.toString();
          } else if (item.analysedBy.toString) {
            // It's an ObjectId
            userId = item.analysedBy.toString();
          } else if (typeof item.analysedBy === 'string') {
            // It's already a string
            userId = item.analysedBy;
          } else {
            // Unknown type, skip
            return;
          }
          
          if (userId && !userIds.includes(userId)) {
            userIds.push(userId);
          }
          itemMap.set(index, userId);
        }
      });
      
      // Fetch all users at once
      if (userIds.length > 0) {
        try {
          const users = await User.find({ _id: { $in: userIds } }).select('firstName lastName email');
          const userMap = new Map(users.map(u => [u._id.toString(), u]));
          
          // Assign populated users back to items
          itemMap.forEach((userId, itemIndex) => {
            const user = userMap.get(userId);
            if (user) {
              job.items[itemIndex].analysedBy = user;
            }
          });
        } catch (userError) {
          console.error('Error populating analysedBy users:', userError);
        }
      }
    }
    
    // Debug logging for fibre analysis report
    // console.log('=== ASSESSMENT FETCH DEBUG ===');
    // console.log('Assessment ID:', job._id);
    // console.log('Assessment fields:', Object.keys(job.toObject()));
    // console.log('fibreAnalysisReport exists:', !!job.fibreAnalysisReport);
    // console.log('fibreAnalysisReport type:', typeof job.fibreAnalysisReport);
    // console.log('fibreAnalysisReport length:', job.fibreAnalysisReport ? job.fibreAnalysisReport.length : 'N/A');
    // if (job.fibreAnalysisReport) {
    //   console.log('fibreAnalysisReport starts with:', job.fibreAnalysisReport.substring(0, 50));
    //   console.log('fibreAnalysisReport ends with:', job.fibreAnalysisReport.substring(job.fibreAnalysisReport.length - 50));
    //   console.log('fibreAnalysisReport middle (100 chars):', job.fibreAnalysisReport.substring(Math.floor(job.fibreAnalysisReport.length / 2) - 50, Math.floor(job.fibreAnalysisReport.length / 2) + 50));
      
    //   // Check for common corruption patterns
    //   console.log('=== CORRUPTION PATTERN CHECK ===');
    //   console.log('Contains null bytes:', job.fibreAnalysisReport.includes('\0'));
    //   console.log('Contains undefined:', job.fibreAnalysisReport.includes('undefined'));
    //   console.log('Contains [object Object]:', job.fibreAnalysisReport.includes('[object Object]'));
    //   console.log('Contains NaN:', job.fibreAnalysisReport.includes('NaN'));
    //   console.log('Contains Infinity:', job.fibreAnalysisReport.includes('Infinity'));
    //   console.log('Contains -Infinity:', job.fibreAnalysisReport.includes('-Infinity'));
    //   console.log('Contains invalid base64 chars:', /[^A-Za-z0-9+/=]/.test(job.fibreAnalysisReport));
      
    //   // More specific NaN detection
    //   if (job.fibreAnalysisReport.includes('NaN')) {
    //     console.log('=== DETAILED NaN ANALYSIS ===');
    //     const nanIndex = job.fibreAnalysisReport.indexOf('NaN');
    //     console.log('First NaN found at index:', nanIndex);
    //     console.log('Context around NaN (50 chars before):', job.fibreAnalysisReport.substring(Math.max(0, nanIndex - 50), nanIndex));
    //     console.log('Context around NaN (50 chars after):', job.fibreAnalysisReport.substring(nanIndex + 3, nanIndex + 53));
        
    //     // Check if it's actually part of base64 data or text content
    //     const beforeContext = job.fibreAnalysisReport.substring(Math.max(0, nanIndex - 10), nanIndex);
    //     const afterContext = job.fibreAnalysisReport.substring(nanIndex + 3, nanIndex + 13);
    //     console.log('Immediate context before NaN:', beforeContext);
    //     console.log('Immediate context after NaN:', afterContext);
        
    //     // Check if it's surrounded by valid base64 characters
    //     const isBase64Context = /^[A-Za-z0-9+/=]*$/.test(beforeContext + afterContext);
    //     console.log('NaN is in base64 context:', isBase64Context);
    //     console.log('=== END DETAILED NaN ANALYSIS ===');
    //   }
      
    //   // Check for other potential PDF corruption patterns
    //   console.log('=== ADDITIONAL CORRUPTION CHECKS ===');
    //   console.log('Contains "null" string:', job.fibreAnalysisReport.includes('null'));
    //   console.log('Contains "undefined" string:', job.fibreAnalysisReport.includes('undefined'));
    //   console.log('Contains "false" string:', job.fibreAnalysisReport.includes('false'));
    //   console.log('Contains "true" string:', job.fibreAnalysisReport.includes('true'));
    //   console.log('Contains "0" string:', job.fibreAnalysisReport.includes('0'));
    //   console.log('Contains "1" string:', job.fibreAnalysisReport.includes('1'));
      
    //   // Check for potential PDF structure issues
    //   console.log('Contains PDF header "JVBERi0xLjMK":', job.fibreAnalysisReport.startsWith('JVBERi0xLjMK'));
    //   console.log('Contains PDF trailer "%%EOF":', job.fibreAnalysisReport.includes('%%EOF'));
    //   console.log('Contains PDF object markers "obj":', job.fibreAnalysisReport.includes('obj'));
    //   console.log('Contains PDF stream markers "stream":', job.fibreAnalysisReport.includes('stream'));
      
    //   // Check for potential encoding issues
    //   console.log('Contains non-ASCII characters:', /[^\x00-\x7F]/.test(job.fibreAnalysisReport));
    //   console.log('Contains control characters:', /[\x00-\x1F\x7F]/.test(job.fibreAnalysisReport));
    //   console.log('=== END ADDITIONAL CORRUPTION CHECKS ===');
    //   console.log('=== END CORRUPTION PATTERN CHECK ===');
    // }
    // console.log('=== END ASSESSMENT FETCH DEBUG ===');
    
    // // Log the final state before sending response
    // console.log('=== PRE-RESPONSE DEBUG ===');
    // if (job.fibreAnalysisReport) {
    //   console.log('About to send - fibreAnalysisReport length:', job.fibreAnalysisReport.length);
    //   console.log('About to send - fibreAnalysisReport starts with:', job.fibreAnalysisReport.substring(0, 50));
    //   console.log('About to send - fibreAnalysisReport ends with:', job.fibreAnalysisReport.substring(job.fibreAnalysisReport.length - 50));
    //   console.log('About to send - fibreAnalysisReport type:', typeof job.fibreAnalysisReport);
    //   console.log('About to send - fibreAnalysisReport is string:', typeof job.fibreAnalysisReport === 'string');
    //   console.log('About to send - fibreAnalysisReport is null:', job.fibreAnalysisReport === null);
    //   console.log('About to send - fibreAnalysisReport is undefined:', job.fibreAnalysisReport === undefined);
    // } else {
    //   console.log('About to send - fibreAnalysisReport is missing/null/undefined');
    // }
    // console.log('=== END PRE-RESPONSE DEBUG ===');

    const needsPlainTransform =
      omitPhotoData ||
      omitPlanFiles ||
      omitFibreReport ||
      omitItems ||
      itemsMaterialTypesRaw.length > 0;

    // Heal duplicate sample refs before responding (persists when flags were wrong).
    // When photo binaries were excluded from this query, persist the heal on a
    // full document. Saving this instance would write items back without image data.
    if (!omitItems && job.items && job.items.length > 0) {
      const { changed } = healReferredFlags(job.items);
      if (changed && !isClosedSurveyAssessment(job)) {
        if (photoBlobExclusions) {
          const fullJob = await AsbestosAssessment.findById(job._id);
          if (fullJob && !isClosedSurveyAssessment(fullJob)) {
            const healed = healReferredFlags(fullJob.items || []);
            if (healed.changed) {
              fullJob.markModified('items');
              await fullJob.save();
            }
          }
        } else {
          job.markModified('items');
          await job.save();
        }
      }
    }

    if (!needsPlainTransform) {
      return res.json(job);
    }

    const plain = job.toObject({ depopulate: false });

    if (omitItems) {
      plain.items = [];
    } else if (itemsMaterialTypesRaw.length > 0) {
      const typeSet = new Set(
        itemsMaterialTypesRaw
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      );
      plain.items = (plain.items || []).filter((item) =>
        typeSet.has(String(item.materialType || '').toLowerCase()),
      );
    }

    if (omitPlanFiles) {
      applyOmitPlanFilesToPlain(plain);
    }
    if (omitFibreReport) {
      applyOmitFibreReportToPlain(plain, job);
    }
    if (omitPhotoData) {
      stripItemPhotoBinaryFromPlainItems(plain.items);
    }

    return res.json(plain);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch assessment job', error: err.message });
  }
});

// Closed asbestos and residential assessments can be read, not changed.
// Unlock, revise, archive, restore, and soft-delete of the whole job stay available.
router.use('/:id', async (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return next();
  }
  const id = String(req.params.id || '');
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  const idToken = `/${id}`;
  const idIndex = id ? path.lastIndexOf(idToken) : -1;
  const afterId =
    idIndex >= 0 ? path.slice(idIndex + idToken.length) : String(req.url || '');
  const action = afterId.split('/').filter(Boolean)[0] || '';
  if (CLOSED_ASSESSMENT_WRITE_EXEMPT.has(action)) return next();
  if (req.method === 'DELETE' && action === '') return next();
  try {
    const job = await AsbestosAssessment.findById(req.params.id)
      .select('archived reportAuthorisedBy jobType')
      .lean();
    if (job && isClosedSurveyAssessment(job)) {
      return res.status(403).json({
        message: 'This assessment is closed and cannot be edited.',
      });
    }
    return next();
  } catch (err) {
    return next(err);
  }
});

// PUT /api/assessments/:id - update assessment job
router.put('/:id', async (req, res) => {
  try {
    // Include fields needed to freeze report references on first authorisation / Fibre ID approval.
    const existingJob = await AsbestosAssessment.findById(req.params.id)
      .select(
        [
          'jobType',
          'state',
          'leadAssessmentScope',
          'leadDiscussionConclusionsByType',
          'projectId',
          'createdAt',
          'status',
          'reportAuthorisedBy',
          'reportAuthorisedAt',
          'reportReference',
          'reportApprovedBy',
          'reportIssueDate',
          'fibreIdReportReference',
          'samplesReceivedDate',
          'noSamplesCollected',
          'labSamplesStatus',
        ].join(' '),
      )
      .lean();
    if (!existingJob) return res.status(404).json({ message: 'Assessment job not found' });

    const { 
      projectId, 
      assessmentDate, 
      status, 
      assessmentScope,
      leadAssessmentScope,
      leadDiscussionConclusionsByType,
      samplesReceivedDate,
      submittedBy,
      samplesSubmittedById,
      turnaroundTime,
      analysisDueDate,
      labSamplesStatus,
      jobSpecificExclusions,
      discussionConclusions,
      notes,
      sitePlan,
      sitePlanFile,
      sitePlanLegend,
      sitePlanLegendTitle,
      sitePlanFigureTitle,
      sitePlanSource,
      sitePlanAppendices,
      LAA,
      state,
      secondaryHeader,
      reportApprovedBy,
      reportIssueDate,
      reportAuthorisedBy,
      reportAuthorisedAt,
      archived,
      noSamplesCollected,
      intrusiveness,
      assessmentType,
      consultantId,
      leadSitePlanAppendices,
      leadAssessmentPlanAppendices
    } = req.body;
    if (!projectId || !assessmentDate) {
      return res.status(400).json({ message: 'projectId and assessmentDate are required' });
    }
    
    const updateData = {
      projectId,
      assessmentDate,
      updatedAt: new Date()
    };
    // Only move status forward. Lab approval used to spread a list row and set
    // report-ready-for-review, which reopened authorised/complete assessments.
    if (status !== undefined) {
      const currentRank = assessmentStatusRank(existingJob.status);
      const nextRank = assessmentStatusRank(status);
      if (nextRank >= 0 && (currentRank < 0 || nextRank >= currentRank)) {
        updateData.status = status;
      }
    }
    
    // Include assessmentScope if provided (not used for residential asbestos assessments)
    if (assessmentScope !== undefined && existingJob.jobType !== 'residential-asbestos') {
      updateData.assessmentScope = assessmentScope;
    }
    
    // Include samples submission data if provided
    if (samplesReceivedDate !== undefined) {
      updateData.samplesReceivedDate = samplesReceivedDate;
    }
    if (submittedBy !== undefined) {
      updateData.submittedBy = submittedBy;
    }
    if (samplesSubmittedById !== undefined) {
      updateData.samplesSubmittedById = samplesSubmittedById;
    }
    if (turnaroundTime !== undefined) {
      updateData.turnaroundTime = turnaroundTime;
    }
    if (analysisDueDate !== undefined) {
      updateData.analysisDueDate = analysisDueDate;
    }
    if (labSamplesStatus !== undefined && ['samples-in-lab', 'analysis-complete'].includes(labSamplesStatus)) {
      updateData.labSamplesStatus = labSamplesStatus;
    }
    if (jobSpecificExclusions !== undefined) {
      updateData.jobSpecificExclusions = jobSpecificExclusions;
    }
    if (discussionConclusions !== undefined) {
      updateData.discussionConclusions = discussionConclusions;
    }
    if (notes !== undefined) {
      updateData.notes = notes;
    }
    if (sitePlan !== undefined) updateData.sitePlan = sitePlan;
    if (sitePlanFile !== undefined) updateData.sitePlanFile = sitePlanFile;
    if (sitePlanLegend !== undefined) updateData.sitePlanLegend = sitePlanLegend;
    if (sitePlanLegendTitle !== undefined) updateData.sitePlanLegendTitle = sitePlanLegendTitle;
    if (sitePlanFigureTitle !== undefined) updateData.sitePlanFigureTitle = sitePlanFigureTitle;
    if (sitePlanSource !== undefined) updateData.sitePlanSource = sitePlanSource;
    if (sitePlanAppendices !== undefined) {
      const sanitizedAppendices = sanitizePlanAppendixList(sitePlanAppendices);
      updateData.sitePlanAppendices = sanitizedAppendices;
      syncLegacySitePlanFieldsFromAppendices(updateData, sanitizedAppendices);
    }
    if (LAA !== undefined) {
      updateData.LAA = LAA;
    }
    if (state !== undefined) {
      const nextState = state && ['ACT', 'NSW', 'Commonwealth'].includes(state) ? state : null;
      updateData.state = nextState;
      const prevState = existingJob.state ?? null;
      if (nextState !== prevState && existingJob.jobType !== 'lead-assessment') {
        try {
          const templateType = existingJob.jobType === 'residential-asbestos'
            ? 'residentialAsbestosAssessment'
            : 'asbestosAssessment';
          const legislation = await getLegislationForReportTemplate(templateType, nextState || 'ACT');
          updateData.legislation = Array.isArray(legislation) ? legislation : [];
        } catch (err) {
          console.error('Error refreshing legislation for assessment update:', err);
        }
      }
    }
    if (secondaryHeader !== undefined) {
      updateData.secondaryHeader = secondaryHeader || null;
    }
    if (reportApprovedBy !== undefined) {
      updateData.reportApprovedBy = reportApprovedBy;
    }
    if (reportIssueDate !== undefined) {
      // Preserve the first Fibre ID issue/authorisation date used for filenames.
      if (!existingJob.reportIssueDate) {
        updateData.reportIssueDate = reportIssueDate;
      }
    }
    if (reportAuthorisedBy !== undefined) {
      const incoming =
        reportAuthorisedBy == null ? '' : String(reportAuthorisedBy).trim();
      // Unlock and revise clear sign-off on their own routes. A lab update must not.
      if (incoming || !isAssessmentReportAuthorised(existingJob)) {
        updateData.reportAuthorisedBy = reportAuthorisedBy;
      }
    }
    if (reportAuthorisedAt !== undefined) {
      // Preserve the first assessment authorisation date for filename continuity.
      if (!existingJob.reportAuthorisedAt) {
        updateData.reportAuthorisedAt = reportAuthorisedAt;
      }
    }
    // Ensure first authorisation always stamps an issue date (server-side fallback).
    const isBecomingAuthorised =
      reportAuthorisedBy !== undefined &&
      reportAuthorisedBy &&
      !existingJob.reportAuthorisedBy;
    if (isBecomingAuthorised && !existingJob.reportAuthorisedAt && !updateData.reportAuthorisedAt) {
      updateData.reportAuthorisedAt = new Date();
    }

    const movingToReportReady =
      updateData.status === 'report-ready-for-review' &&
      assessmentStatusRank(existingJob.status) < assessmentStatusRank('report-ready-for-review');
    const signingOffAssessment =
      isBecomingAuthorised ||
      movingToReportReady ||
      (updateData.status === 'complete' && existingJob.status !== 'complete');
    if (signingOffAssessment) {
      const ldError = await ldSuppliedSignOffError(existingJob);
      if (ldError) return res.status(400).json({ message: ldError });
    }

    // Freeze Fibre ID report reference once (first Fibre ID approval).
    const isBecomingFibreIdApproved =
      reportApprovedBy !== undefined &&
      reportApprovedBy &&
      !existingJob.reportApprovedBy;
    if (isBecomingFibreIdApproved && req.user?.labSignatory !== true) {
      return res.status(403).json({
        message: 'Only lab signatories can authorise Fibre ID reports',
      });
    }
    if (isBecomingFibreIdApproved && isPlaceholderReportReference(existingJob.fibreIdReportReference)) {
      const issueDate =
        existingJob.reportIssueDate ||
        updateData.reportIssueDate ||
        new Date();
      if (!existingJob.reportIssueDate && !updateData.reportIssueDate) {
        updateData.reportIssueDate = issueDate;
      }
      const projectIdValue =
        existingJob.projectId?._id ||
        existingJob.projectId ||
        (projectId && typeof projectId === 'object' ? projectId._id || projectId.id : projectId);
      let projectID = 'Unknown';
      let siteName = 'Unknown';
      try {
        const project = await Project.findById(projectIdValue).select('projectID name').lean();
        if (project?.projectID) projectID = project.projectID;
        if (project?.name) siteName = project.name;
      } catch (_) {}

      updateData.fibreIdReportReference = toReportReference(
        buildFibreIDFilename({
          projectId: projectID,
          siteName,
          reportIssueDate: issueDate,
          includeRevision: false,
          includeExtension: false,
        }),
      );
    }

    // Freeze assessment report reference once (first authorisation), based on authorised filename without revX.
    // Also rebuild if an earlier bug froze Unknown_* or [DRAFT] placeholders.
    const shouldFreezeOrRepairReportReference =
      isPlaceholderReportReference(existingJob.reportReference) &&
      (isBecomingAuthorised ||
        existingJob.reportAuthorisedBy ||
        (reportAuthorisedBy !== undefined && reportAuthorisedBy));
    if (shouldFreezeOrRepairReportReference) {
      const issueDate =
        existingJob.reportAuthorisedAt ||
        updateData.reportAuthorisedAt ||
        new Date();
      if (!existingJob.reportAuthorisedAt && !updateData.reportAuthorisedAt) {
        updateData.reportAuthorisedAt = issueDate;
      }
      const projectIdValue =
        existingJob.projectId?._id ||
        existingJob.projectId ||
        (projectId && typeof projectId === 'object' ? projectId._id || projectId.id : projectId);
      let sequenceNumber = 1;
      try {
        const parsedIssueDate = new Date(issueDate);
        if (!Number.isNaN(parsedIssueDate.getTime()) && projectIdValue) {
          const startOfDay = new Date(parsedIssueDate);
          startOfDay.setHours(0, 0, 0, 0);
          const endOfDay = new Date(parsedIssueDate);
          endOfDay.setHours(23, 59, 59, 999);
          const isResidential = existingJob.jobType === 'residential-asbestos';
          const typeFilter = isResidential
            ? { jobType: 'residential-asbestos' }
            : { jobType: { $nin: ['residential-asbestos', 'lead-assessment'] } };
          const sameDayAssessments = await AsbestosAssessment.find({
            projectId: projectIdValue,
            reportAuthorisedAt: { $gte: startOfDay, $lte: endOfDay },
            ...typeFilter,
            $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
          })
            .select('_id createdAt')
            .sort({ createdAt: 1 })
            .lean();
          // Include current job if it is not yet in the result set.
          const ids = sameDayAssessments.map((a) => String(a._id));
          if (!ids.includes(String(existingJob._id))) {
            sameDayAssessments.push({ _id: existingJob._id, createdAt: existingJob.createdAt });
            sameDayAssessments.sort(
              (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0),
            );
          }
          const idx = sameDayAssessments.findIndex(
            (a) => String(a._id) === String(existingJob._id),
          );
          if (idx >= 0) sequenceNumber = idx + 1;
        }
      } catch (sequenceErr) {
        console.error('Failed to calculate assessment sequence for report reference:', sequenceErr);
      }

      let projectID = 'Unknown';
      let siteName = 'Unknown';
      try {
        const project = await Project.findById(projectIdValue).select('projectID name').lean();
        if (project?.projectID) projectID = project.projectID;
        if (project?.name) siteName = project.name;
      } catch (_) {}

      updateData.reportReference = toReportReference(
        buildAsbestosAssessmentFilename({
          projectId: projectID,
          siteName,
          reportIssueDate: issueDate,
          sequenceNumber,
          isResidential: existingJob.jobType === 'residential-asbestos',
          includeRevision: false,
          includeExtension: false,
        }),
      );
    }
    if (archived !== undefined) {
      updateData.archived = archived;
    }
    if (noSamplesCollected !== undefined) {
      updateData.noSamplesCollected = !!noSamplesCollected;
    }
    if (intrusiveness !== undefined && ['non-intrusive', 'intrusive'].includes(intrusiveness)) {
      updateData.intrusiveness = intrusiveness;
    }
    if (existingJob.jobType === 'lead-assessment') {
      if (assessmentType !== undefined) {
        const valid = Array.isArray(assessmentType) ? assessmentType.filter((t) => ['paint', 'paint-xrf', 'dust', 'soil'].includes(t)) : [];
        updateData.assessmentType = valid;
      }
      if (consultantId !== undefined) {
        updateData.consultantId = consultantId || null;
      }
      if (leadAssessmentScope !== undefined) {
        const allowedKeys = new Set(['paint', 'paint-xrf', 'dust', 'soil']);
        const prevScope =
          existingJob.leadAssessmentScope &&
          typeof existingJob.leadAssessmentScope === 'object' &&
          !Array.isArray(existingJob.leadAssessmentScope)
            ? { ...existingJob.leadAssessmentScope }
            : {};
        if (leadAssessmentScope && typeof leadAssessmentScope === 'object' && !Array.isArray(leadAssessmentScope)) {
          const cleaned = {};
          for (const [k, v] of Object.entries(leadAssessmentScope)) {
            if (!allowedKeys.has(k)) continue;
            if (!Array.isArray(v)) {
              cleaned[k] = [];
              continue;
            }
            cleaned[k] = v
              .filter((row) => row && typeof row === 'object')
              .map((row) => ({
                roomArea: typeof row.roomArea === 'string' ? row.roomArea.trim() : '',
                locations: typeof row.locations === 'string' ? row.locations.trim() : '',
              }))
              .filter((row) => row.roomArea || row.locations);
          }
          updateData.leadAssessmentScope = { ...prevScope, ...cleaned };
        } else {
          updateData.leadAssessmentScope = prevScope;
        }
      }
      if (leadDiscussionConclusionsByType !== undefined) {
        const allowedKeys = new Set(['paint', 'dust', 'soil']);
        const prevDiscussion =
          existingJob.leadDiscussionConclusionsByType &&
          typeof existingJob.leadDiscussionConclusionsByType === 'object' &&
          !Array.isArray(existingJob.leadDiscussionConclusionsByType)
            ? { ...existingJob.leadDiscussionConclusionsByType }
            : {};
        if (
          leadDiscussionConclusionsByType &&
          typeof leadDiscussionConclusionsByType === 'object' &&
          !Array.isArray(leadDiscussionConclusionsByType)
        ) {
          const cleaned = {};
          for (const [k, v] of Object.entries(leadDiscussionConclusionsByType)) {
            if (!allowedKeys.has(k)) continue;
            cleaned[k] = typeof v === 'string' ? v : '';
          }
          updateData.leadDiscussionConclusionsByType = { ...prevDiscussion, ...cleaned };
        } else {
          updateData.leadDiscussionConclusionsByType = prevDiscussion;
        }
      }

      if (leadSitePlanAppendices !== undefined) {
        updateData.leadSitePlanAppendices = sanitizePlanAppendixList(leadSitePlanAppendices);
      }
      if (leadAssessmentPlanAppendices !== undefined) {
        updateData.leadAssessmentPlanAppendices = sanitizePlanAppendixList(leadAssessmentPlanAppendices);
      }
    }

    updateData.$unset = { pdfBuffer: 1, pdfReadyAt: 1, pdfFilename: 1 };

    // Fetch existing doc to detect newly set assessment report authorisation (requester email) and Fibre ID approval (sample submitter email)
    const existing = await AsbestosAssessment.findById(req.params.id)
      .select('reportAuthorisedBy reportApprovedBy authorisationRequestedBy')
      .lean();

    const job = await AsbestosAssessment.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true }
    ).populate({
      path: "projectId",
      select: "projectID name client",
      populate: {
        path: "client",
        select: "name contact1Name contact1Email address"
      }
    }).populate('assessorId');
    
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    // First time samples are sent, record that the current lab samples were part of that submission.
    if (samplesReceivedDate !== undefined && !existingJob.samplesReceivedDate) {
      const fullForStamp = await AsbestosAssessment.findById(req.params.id);
      if (fullForStamp && stampLabSamples(fullForStamp, fullForStamp.samplesReceivedDate || new Date())) {
        await fullForStamp.save();
      }
    }

    // Assessment report authorisation: notify the user who requested authorisation (separate from Fibre ID approval)
    const assessmentReportWasAuthorised = !!(existing && existing.reportAuthorisedBy);
    const assessmentReportNowAuthorised = !!job.reportAuthorisedBy;
    if (existing && !assessmentReportWasAuthorised && assessmentReportNowAuthorised) {
      try {
        const {
          addReportCategories,
          REPORT_CATEGORIES,
        } = require('../services/projectReportCategoriesService');
        const jt = job.jobType || 'asbestos-assessment';
        if (jt === 'asbestos-assessment' || jt === 'residential-asbestos') {
          await addReportCategories(
            job.projectId?._id || job.projectId,
            REPORT_CATEGORIES.ASBESTOS_ASSESSMENT,
          );
        }
      } catch (err) {
        console.error('Error updating report categories for assessment:', err);
      }
    }
    if (existing && !assessmentReportWasAuthorised && assessmentReportNowAuthorised && job.authorisationRequestedBy) {
      const surveyPath =
        job.jobType === 'residential-asbestos'
          ? 'residential-asbestos'
          : 'asbestos-assessment';
      const reportLabel =
        job.jobType === 'residential-asbestos'
          ? 'Residential asbestos assessment'
          : 'Asbestos assessment';
      const projectName = job.projectId?.name || 'Unknown Project';
      const projectID = job.projectId?.projectID || 'N/A';

      await notifyAuthorisationRequesterOnApproval({
        authorisationRequestedBy: job.authorisationRequestedBy,
        wasAlreadyAuthorised: assessmentReportWasAuthorised,
        isNowAuthorised: assessmentReportNowAuthorised,
        approverName: job.reportAuthorisedBy || 'Unknown',
        reportTypeLabel: reportLabel,
        subjectIdentifier: projectID,
        details: [
          { label: 'Project', value: `${projectName} (${projectID})` },
        ],
        viewUrl: `${getFrontendUrl()}/surveys/${surveyPath}`,
      });
    }

    // Send notification to the user who submitted samples when Fibre ID report is newly authorised (samples analysed)
    const fibreIdWasNotApproved = !(existing && existing.reportApprovedBy);
    const fibreIdNowApproved = !!job.reportApprovedBy;
    if (existing && fibreIdWasNotApproved && fibreIdNowApproved && job.samplesSubmittedById) {
      try {
        const submitter = await User.findById(job.samplesSubmittedById)
          .select('firstName lastName email');
        if (submitter && submitter.email) {
          const projectName = job.projectId?.name || 'Unknown Project';
          const projectID = job.projectId?.projectID || 'N/A';
          const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
          const surveyPath = job.jobType === 'residential-asbestos' ? 'residential-asbestos' : 'asbestos-assessment';
          const jobUrl = `${frontendUrl}/surveys/${surveyPath}/${job._id}/items`;
          await sendMail({
            to: submitter.email,
            subject: `Samples Analysed - ${projectID}: Fibre ID Report Ready`,
            text: `
The samples you submitted to the lab have been analysed.

Project: ${projectName} (${projectID})

You can view the assessment and Fibre ID report at: ${jobUrl}
            `.trim(),
            html: `
              <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
                <div style="margin-bottom: 30px;">
                  <h1 style="color: rgb(25, 138, 44); font-size: 24px; margin: 0; padding: 0;">L&D Consulting App</h1>
                </div>
                <div style="color: #333; line-height: 1.6;">
                  <h2 style="color: rgb(25, 138, 44); margin-bottom: 20px;">Samples Analysed</h2>
                  <p>Hello ${submitter.firstName},</p>
                  <p>The samples you submitted to the lab have been analysed and the Fibre ID report has been authorised.</p>
                  <div style="background-color: #f5f5f5; padding: 15px; border-radius: 4px; margin: 20px 0;">
                    <p style="margin: 5px 0;"><strong>Project:</strong> ${projectName}</p>
                    <p style="margin: 5px 0;"><strong>Project ID:</strong> ${projectID}</p>
                  </div>
                  <div style="text-align: center; margin: 30px 0;">
                    <a href="${jobUrl}" style="background-color: rgb(25, 138, 44); color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">View Assessment</a>
                  </div>
                  <hr style="border: none; border-top: 1px solid #e0e0e0; margin: 30px 0;">
                  <p style="color: #666; font-size: 12px;">This is an automated message, please do not reply to this email.</p>
                </div>
              </div>
            `,
          });
        }
      } catch (emailError) {
        console.error('Error sending sample submitter notification email:', emailError);
      }
    }

    res.json(job);
  } catch (err) {
    res.status(400).json({ message: 'Failed to update assessment job', error: err.message });
  }
});

// PATCH /api/assessments/:id/report-viewed - record that Fibre ID report was viewed (persists so Authorise/Send for Authorisation stays visible after refresh)
router.patch('/:id/report-viewed', auth, async (req, res) => {
  try {
    const job = await AsbestosAssessment.findByIdAndUpdate(
      req.params.id,
      { reportViewedAt: new Date(), updatedAt: new Date() },
      { new: true }
    ).select('_id reportViewedAt');
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    res.json(job);
  } catch (err) {
    res.status(400).json({ message: 'Failed to record report viewed', error: err.message });
  }
});

// PATCH /api/assessments/:id/archive - mark assessment as complete (removes from table)
router.patch('/:id/archive', auth, async (req, res) => {
  try {
    const user = req.user;
    if (!user) return res.status(401).json({ message: 'Not authenticated' });
    const canComplete = user.role === 'admin' || user.role === 'super_admin' || user.role === 'manager' || user.canSetJobComplete === true;
    if (!canComplete) {
      return res.status(403).json({
        message: 'You do not have permission to complete asbestos assessments. Admin, manager, or Can Set Job Complete approval required.',
      });
    }
    const existing = await AsbestosAssessment.findById(req.params.id)
      .select('jobType noSamplesCollected samplesReceivedDate labSamplesStatus reportApprovedBy')
      .lean();
    if (!existing) return res.status(404).json({ message: 'Assessment job not found' });
    const ldError = await ldSuppliedSignOffError(existing);
    if (ldError) return res.status(400).json({ message: ldError });

    const job = await AsbestosAssessment.findByIdAndUpdate(
      req.params.id,
      { archived: true, updatedAt: new Date() },
      { new: true }
    )
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name contact1Name contact1Email address" },
      })
      .populate('assessorId');
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    res.json(job);
  } catch (err) {
    res.status(400).json({ message: 'Failed to archive assessment', error: err.message });
  }
});

// POST /api/assessments/:id/send-for-authorisation
// Used for both:
// 1) Fibre ID report approval (reportApprovedBy not set) — emails lab signatories, from L&D Supplied Jobs
// 2) Assessment report authorisation (status report-ready-for-review / complete) — emails report proofers, from Surveys
router.post('/:id/send-for-authorisation', auth, checkPermission('asbestos.edit'), async (req, res) => {
  try {
    const assessment = await AsbestosAssessment.findById(req.params.id)
      .populate({
        path: 'projectId',
        select: 'name projectID',
        populate: {
          path: 'client',
          select: 'name'
        }
      });

    if (!assessment) {
      return res.status(404).json({ message: 'Assessment not found' });
    }

    const fibreIdApproved = !!(
      assessment.reportApprovedBy &&
      String(assessment.reportApprovedBy).trim()
    );
    const isFibreIdAuthorisationRequest = !fibreIdApproved;
    if (!isFibreIdAuthorisationRequest && isAssessmentReportAuthorised(assessment)) {
      return res.status(400).json({
        message: 'Report has already been authorised'
      });
    }
    const labAnalysisComplete =
      assessment.labSamplesStatus === 'analysis-complete' ||
      ['sample-analysis-complete', 'report-ready-for-review', 'complete'].includes(
        assessment.status,
      );
    const assessmentReportReady = ['report-ready-for-review', 'complete'].includes(
      assessment.status,
    );

    if (isFibreIdAuthorisationRequest) {
      if (!labAnalysisComplete) {
        return res.status(400).json({
          message:
            'Sample analysis must be complete before sending the Fibre ID report for authorisation',
        });
      }
    } else if (!assessmentReportReady) {
      return res.status(400).json({
        message:
          'Assessment report must be ready for review before sending for authorisation',
      });
    } else {
      const ldError = await ldSuppliedSignOffError(assessment);
      if (ldError) return res.status(400).json({ message: ldError });
    }

    const recipientRoleLabel = isFibreIdAuthorisationRequest
      ? 'lab signatory'
      : 'report proofer';
    const recipientUsers = await User.find(
      isFibreIdAuthorisationRequest
        ? { labSignatory: true, isActive: true }
        : { reportProofer: true, isActive: true }
    ).select('firstName lastName email');

    if (recipientUsers.length === 0) {
      return res.status(400).json({
        message: `No ${recipientRoleLabel} users found`
      });
    }

    const requesterName =
      req.user?.firstName && req.user?.lastName
        ? `${req.user.firstName} ${req.user.lastName}`
        : req.user?.email || 'A user';

    assessment.authorisationRequestedBy = req.user._id;
    await assessment.save();

    const projectName = assessment.projectId?.name || 'Unknown Project';
    const projectID = assessment.projectId?.projectID || 'N/A';
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    const surveyPath = assessment.jobType === 'residential-asbestos' ? 'residential-asbestos' : 'asbestos-assessment';
    const assessmentReportLabel = assessment.jobType === 'residential-asbestos'
      ? 'Residential Asbestos Assessment'
      : 'Asbestos Assessment';

    const reportLabel = isFibreIdAuthorisationRequest
      ? 'Fibre ID'
      : assessmentReportLabel;
    const jobUrl = isFibreIdAuthorisationRequest
      ? `${frontendUrl}/fibre-id/ldjobs`
      : `${frontendUrl}/surveys/${surveyPath}`;
    const subject = isFibreIdAuthorisationRequest
      ? `Report Authorisation Required - ${projectID}: Fibre ID Report`
      : `Report Authorisation Required - ${projectID}: ${assessmentReportLabel} Report`;

    const emailPromises = recipientUsers.map(async (user) => {
      try {
        await sendMail({
          to: user.email,
          subject,
          text: `
A ${reportLabel} report is ready for authorisation.

Project: ${projectName} (${projectID})
Requested by: ${requesterName}

Please review and authorise the report at: ${jobUrl}
          `,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
              <div style="margin-bottom: 30px;">
                <h1 style="color: rgb(25, 138, 44); font-size: 24px; margin: 0; padding: 0;">L&D Consulting App</h1>
              </div>
              <div style="color: #333; line-height: 1.6;">
                <h2 style="color: rgb(25, 138, 44); margin-bottom: 20px;">Report Authorisation Required</h2>
                <p>Hello ${user.firstName},</p>
                <p>A ${reportLabel} report is ready for your authorisation:</p>
                <div style="background-color: #f5f5f5; padding: 15px; border-radius: 4px; margin: 20px 0;">
                  <p style="margin: 5px 0;"><strong>Project:</strong> ${projectName}</p>
                  <p style="margin: 5px 0;"><strong>Project ID:</strong> ${projectID}</p>
                  <p style="margin: 5px 0;"><strong>Requested by:</strong> ${requesterName}</p>
                </div>
                <div style="text-align: center; margin: 30px 0;">
                  <a href="${jobUrl}" style="background-color: rgb(25, 138, 44); color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Review Report</a>
                </div>
                <p>Please review and authorise the report at your earliest convenience.</p>
                <hr style="border: none; border-top: 1px solid #e0e0e0; margin: 30px 0;">
                <p style="color: #666; font-size: 12px;">This is an automated message, please do not reply to this email.</p>
              </div>
            </div>
          `
        });
      } catch (emailError) {
        console.error(`Failed to send email to ${user.email}:`, emailError);
        throw emailError;
      }
    });

    await Promise.all(emailPromises);

    res.json({
      message: `Authorisation request emails sent successfully to ${recipientUsers.length} ${recipientRoleLabel} user(s)`,
      recipients: recipientUsers.map(u => ({ email: u.email, name: `${u.firstName} ${u.lastName}` })),
      stage: isFibreIdAuthorisationRequest ? 'fibre-id' : 'assessment-report',
    });
  } catch (err) {
    console.error('Error sending authorisation request emails:', err);
    res.status(500).json({ message: 'Failed to send authorisation request emails', error: err.message });
  }
});

// GET /api/assessments/:id/items/:itemId/photos/data — full image payloads for item photos (lazy load)
router.get('/:id/items/:itemId/photos/data', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id).select('items');
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });
    const photographs = (item.photographs || []).map((p) => ({
      _id: p._id,
      data: p.data,
      fullResolutionData: p.fullResolutionData,
    }));
    res.json({ photographs });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch item photo data', error: err.message });
  }
});

// GET /api/assessments/:id/items/:itemId/referred-locations/:referredIndex/photos/data
router.get('/:id/items/:itemId/referred-locations/:referredIndex/photos/data', async (req, res) => {
  try {
    const referredIndex = parseInt(req.params.referredIndex, 10);
    if (Number.isNaN(referredIndex) || referredIndex < 0) {
      return res.status(400).json({ message: 'Invalid referred index' });
    }
    const job = await AsbestosAssessment.findById(req.params.id).select('items');
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });
    const referredLocations = item.referredLocations || [];
    const loc = referredLocations[referredIndex];
    if (!loc) return res.status(404).json({ message: 'Referred location not found' });
    const photographs = (loc.photographs || []).map((p) => ({
      _id: p._id,
      data: p.data,
      fullResolutionData: p.fullResolutionData,
    }));
    res.json({ photographs });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch referred photo data', error: err.message });
  }
});

// GET /api/assessments/:id/items - list items for a job (populate project and assessor)
// Query: omitPhotoData=1 strips photograph base64 (lazy-load via .../photos/data)
router.get('/:id/items', async (req, res) => {
  try {
    const omitPhotoData =
      req.query.omitPhotoData === '1' || req.query.omitPhotoData === 'true';
    const job = await AsbestosAssessment.findById(req.params.id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: {
          path: "client",
          select: "name contact1Name contact1Email address"
        }
      })
      .populate('assessorId');
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    // Heal duplicate sample refs: only one primary sample per ref; rest are referred.
    const { changed } = healReferredFlags(job.items || []);
    if (changed) {
      job.markModified('items');
      await job.save();
    }

    if (!omitPhotoData) {
      return res.json(job.items || []);
    }

    const items = (job.items || []).map((item) =>
      typeof item.toObject === 'function' ? item.toObject() : { ...item },
    );
    stripItemPhotoBinaryFromPlainItems(items);
    res.json(items);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch items', error: err.message });
  }
});

// POST /api/assessments/:id/items - add item to a job
router.post('/:id/items', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    // Ensure items array exists (may be undefined on older documents)
    if (!Array.isArray(job.items)) {
      job.items = [];
      job.markModified('items');
    }
    const beforeLabRefs = labSampleRefSet(job.items);
    const samplesSent = samplesHaveBeenSent(job);
    // Adding an item before samples go to the lab reopens site works.
    // Once samples are with the lab, keep the assessment where it is and record the sample-set change instead.
    const resetStatuses = ['site-works-complete', 'samples-with-lab', 'sample-analysis-complete'];
    if (!samplesSent && !isAssessmentReportAuthorised(job) && resetStatuses.includes(job.status)) {
      job.status = 'in-progress';
    }
    job.items.push(req.body);
    healReferredFlags(job.items);
    job.markModified('items');
    if (samplesSent) {
      applyLabSampleSetChange(job, beforeLabRefs);
    }
    clearAssessmentPdfFields(job);
    await job.save();
    res.status(201).json(job.items[job.items.length - 1]);
  } catch (err) {
    console.error('Error adding assessment item:', err);
    const isValidation = err.name === 'ValidationError';
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    res.status(isValidation ? 400 : 500).json({
      message: isValidation ? 'Validation failed' : 'Failed to add item',
      error: err.message,
      ...(isValidation && err.errors && { errors: err.errors }),
    });
  }
});

// PUT /api/assessments/:id/items/reorder - reorder items (array order drives UI + report)
// Must be registered before /:id/items/:itemId so "reorder" is not treated as an itemId.
router.put('/:id/items/reorder', async (req, res) => {
  try {
    const { itemIds } = req.body;
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      return res.status(400).json({ message: 'itemIds array is required' });
    }

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const items = job.items || [];
    if (itemIds.length !== items.length) {
      return res.status(400).json({
        message: 'itemIds length must match the number of assessment items',
      });
    }

    const byId = new Map(items.map((item) => [item._id.toString(), item]));
    const reordered = [];
    for (const id of itemIds) {
      const item = byId.get(String(id));
      if (!item) {
        return res.status(400).json({ message: `Unknown item id: ${id}` });
      }
      reordered.push(item);
      byId.delete(String(id));
    }
    if (byId.size > 0) {
      return res.status(400).json({ message: 'itemIds must include every assessment item exactly once' });
    }

    // Heal referred flags on current order first, then apply new order (flags are stable).
    healReferredFlags(items);
    job.items.splice(0, job.items.length, ...reordered);
    job.markModified('items');
    clearAssessmentPdfFields(job);
    await job.save();
    res.json(job.items || []);
  } catch (err) {
    res.status(400).json({ message: 'Failed to reorder items', error: err.message });
  }
});

// PUT /api/assessments/:id/items/:itemId - update item
router.put('/:id/items/:itemId', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Item not found' });

    const beforeLabRefs = labSampleRefSet(job.items || []);
    const samplesSent = samplesHaveBeenSent(job);
    const oldSampleRef = item.sampleReference ? String(item.sampleReference).trim() : '';
    Object.assign(item, req.body);
    item.updatedAt = new Date();
    job.markModified('items');

    // When sample reference is changed on an item, cascade the new value to all other items that had the old value
    if (req.body.sampleReference !== undefined) {
      const newSampleRef = item.sampleReference ? String(item.sampleReference).trim() : '';
      if (oldSampleRef !== '' && newSampleRef !== '' && oldSampleRef !== newSampleRef) {
        job.items.forEach((other) => {
          if (other._id.toString() !== req.params.itemId) {
            const otherRef = other.sampleReference ? String(other.sampleReference).trim() : '';
            if (otherRef === oldSampleRef) {
              other.sampleReference = newSampleRef;
              other.updatedAt = new Date();
            }
          }
        });
      }
    }

    // After sample-ref changes, ensure only one primary per shared sample reference
    healReferredFlags(job.items || []);
    job.markModified('items');
    if (samplesSent) {
      applyLabSampleSetChange(job, beforeLabRefs);
    }
    clearAssessmentPdfFields(job);
    await job.save();
    res.json(item);
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    res.status(400).json({ message: 'Failed to update item', error: err.message });
  }
});

// PATCH /api/assessments/:id/status - update assessment status
router.patch('/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    if (!status) {
      return res.status(400).json({ message: 'Status is required' });
    }

    // Validate status
    const validStatuses = [
      'in-progress',
      'samples-with-lab',
      'sample-analysis-complete',
      'report-ready-for-review',
      'complete'
    ];

    if (!validStatuses.includes(status)) {
      return res.status(400).json({ 
        message: 'Invalid status. Must be one of: ' + validStatuses.join(', ') 
      });
    }

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const movingToReportReady =
      status === 'report-ready-for-review' &&
      assessmentStatusRank(job.status) < assessmentStatusRank('report-ready-for-review');
    if ((status === 'complete' && job.status !== 'complete') || movingToReportReady) {
      const ldError = await ldSuppliedSignOffError(job);
      if (ldError) return res.status(400).json({ message: ldError });
    }
    
    job.status = status;
    job.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();
    
    res.json(job);
  } catch (err) {
    res.status(400).json({ message: 'Failed to update assessment status', error: err.message });
  }
});

// PATCH /api/assessments/:id/unlock - unlock job for editing (admin only); sets status to report-ready-for-review, clears authorisation
router.patch('/:id/unlock', auth, checkPermission(['admin.update']), async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    if (!['report-ready-for-review', 'complete'].includes(job.status)) {
      return res.status(400).json({
        message: `Cannot unlock assessment with status: ${job.status}. Only report-ready-for-review or complete jobs can be unlocked.`
      });
    }

    job.status = 'report-ready-for-review';
    job.archived = false;
    job.markModified('archived');
    job.reportAuthorisedBy = undefined;
    job.markModified('reportAuthorisedBy');
    // Preserve first authorisation date for stable filename date across revisions.
    job.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({
      message: 'Assessment unlocked successfully. Job is now report ready for review and can be edited.',
      job
    });
  } catch (err) {
    res.status(500).json({ message: err.message || 'Failed to unlock assessment' });
  }
});

// PATCH /api/assessments/:id/revise-report — from Project Reports: reopen authorised assessment for editing (non-admin path)
router.patch('/:id/revise-report', auth, checkPermission('asbestos.edit'), async (req, res) => {
  let archive = null;
  let saved = false;
  try {
    const job = await AsbestosAssessment.findById(req.params.id)
      .select('jobType status reportAuthorisedBy reportAuthorisedAt revision projectId')
      .lean();
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    if (job.jobType === 'lead-assessment') {
      return res.status(400).json({ message: 'Revise report is not supported for lead assessments' });
    }

    const authorised =
      job.reportAuthorisedBy != null &&
      String(job.reportAuthorisedBy).trim() !== '';
    const eligibleStatus = ['report-ready-for-review', 'complete'].includes(job.status);
    if (!eligibleStatus || !authorised) {
      return res.status(400).json({
        message:
          'This assessment cannot be revised from Project Reports. It must be authorised (final sign-off) and in report-ready-for-review or complete status.',
        unchanged: true,
      });
    }

    const request = readRevisionRequest(req);
    const currentRevision = typeof job.revision === 'number' ? job.revision : 0;
    if (!request.informal) {
      archive = await archiveSupersededPdf({
        reportType: 'asbestos_assessment',
        reportId: job._id,
        reportKey: 'asbestos_assessment',
        projectId: job.projectId,
        currentRevision,
        reason: request.reason,
        revisedBy: req.user._id || req.user.id,
        pdfBuffer: request.pdfBuffer,
        filename: request.filename,
        issuedAt: job.reportAuthorisedAt,
        approvedBy: job.reportAuthorisedBy,
      });
    }

    const project = await Project.findById(job.projectId).select('categories').lean();
    const isResidentialProject =
      Array.isArray(project?.categories) &&
      project.categories.includes('Residential Asbestos Assessment');
    const legacyOrStandardType =
      !job.jobType || job.jobType === 'asbestos-assessment';
    const nextJobType =
      isResidentialProject && legacyOrStandardType ? 'residential-asbestos' : job.jobType;

    const $set = {
      status: 'report-ready-for-review',
      archived: false,
      updatedAt: new Date(),
    };
    if (nextJobType && nextJobType !== job.jobType) {
      $set.jobType = nextJobType;
    }
    if (!request.informal) {
      $set.revision = currentRevision + 1;
    }

    await AsbestosAssessment.updateOne(
      { _id: job._id },
      {
        $set,
        $unset: {
          reportAuthorisedBy: 1,
          reportAuthorisedAt: 1,
          reportReference: 1,
          authorisationRequestedBy: 1,
          authorisationRequestedByEmail: 1,
          pdfBuffer: 1,
          pdfReadyAt: 1,
          pdfFilename: 1,
        },
      },
    );
    saved = true;

    try {
      const {
        invalidateReportCategories,
      } = require('../services/projectReportCategoriesService');
      await invalidateReportCategories(job.projectId);
    } catch (err) {
      console.error('Error invalidating report categories after assessment revise:', err);
    }

    const notificationWarning = request.informal
      ? null
      : await notifyEmployeeRevision({
          user: req.user,
          projectId: job.projectId,
          reportLabel: nextJobType === 'residential-asbestos'
            ? 'Residential asbestos assessment report'
            : REPORT_LABELS.asbestos_assessment,
          revisionNumber: currentRevision + 1,
          reason: request.reason,
        });

    res.json({
      message: request.informal
        ? 'Assessment report reopened for editing without a new revision. Authorisation has been cleared; open the job from Surveys and re-authorise when ready.'
        : 'Assessment report revised for editing. Authorisation has been cleared; open the job from Surveys to edit and re-authorise when ready.',
      notificationWarning,
      job: {
        _id: job._id,
        jobType: nextJobType,
        status: 'report-ready-for-review',
        revision: request.informal ? currentRevision : currentRevision + 1,
      },
    });
  } catch (err) {
    if (!saved) await rollbackArchive(archive);
    return sendRevisionError(res, err);
  }
});

// PATCH /api/assessments/:id/ready-for-analysis - mark entire assessment as ready for analysis (DEPRECATED)
router.patch('/:id/ready-for-analysis', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    job.status = "samples-with-lab"; // Updated to use new status
    job.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();
    
    res.json(job);
  } catch (err) {
    res.status(400).json({ message: 'Failed to mark assessment ready for analysis', error: err.message });
  }
});

// PATCH /api/assessments/:id/items/:itemId/ready-for-analysis - mark item as ready for analysis
router.patch('/:id/items/:itemId/ready-for-analysis', async (req, res) => {
  try {
    const { readyForAnalysis } = req.body;
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Item not found' });
    
    item.readyForAnalysis = readyForAnalysis;
    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();
    
    res.json(item);
  } catch (err) {
    res.status(400).json({ message: 'Failed to update item ready for analysis status', error: err.message });
  }
});

// DELETE /api/assessments/:id/items/:itemId - delete item
router.delete('/:id/items/:itemId', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Item not found' });
    const beforeLabRefs = labSampleRefSet(job.items || []);
    const samplesSent = samplesHaveBeenSent(job);
    // Use pull() to remove subdocument from array (recommended for Mongoose)
    job.items.pull(req.params.itemId);
    healReferredFlags(job.items || []);
    job.markModified('items');
    if (samplesSent) {
      applyLabSampleSetChange(job, beforeLabRefs);
    }
    clearAssessmentPdfFields(job);
    await job.save();
    res.json({ message: 'Item deleted' });
  } catch (err) {
    console.error('Error deleting item:', err);
    if (err.statusCode) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    res.status(400).json({ message: 'Failed to delete item', error: err.message });
  }
});

// POST /api/assessments/:id/items/:itemId/photos - add photo to assessment item
router.post('/:id/items/:itemId/photos', async (req, res) => {
  try {
    const { photoData, includeInReport = true } = req.body;

    if (!photoData) {
      return res.status(400).json({ message: 'Photo data is required' });
    }

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    // Initialize photographs array if it doesn't exist
    if (!item.photographs) {
      item.photographs = [];
    }

    // Calculate next photo number for this item
    const existingPhotoNumbers = item.photographs.map(p => p.photoNumber || 0);
    const nextPhotoNumber = existingPhotoNumbers.length > 0 ? Math.max(...existingPhotoNumbers) + 1 : 1;
    
    // If this is the first photo and no photo numbers exist, start from 1
    const actualPhotoNumber = item.photographs.length === 0 ? 1 : nextPhotoNumber;

    // Temporary mitigation: do not store full-resolution images for new uploads
    // across assessment flows. Existing stored full-res data remains untouched.

    // Add new photo
    item.photographs.push({
      data: photoData,
      includeInReport: includeInReport,
      uploadedAt: new Date(),
      photoNumber: actualPhotoNumber,
    });

    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.status(201).json(item);
  } catch (err) {
    console.error('Error adding photo to assessment item:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// PATCH /api/assessments/:id/items/:itemId/photos/:photoId - replace image data and/or arrows (e.g. after rotate)
router.patch('/:id/items/:itemId/photos/:photoId', async (req, res) => {
  try {
    const { photoData, arrows } = req.body;

    if (photoData === undefined && arrows === undefined) {
      return res.status(400).json({ message: 'photoData and/or arrows is required' });
    }

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) {
      return res.status(404).json({ message: 'Photo not found' });
    }

    if (photoData !== undefined && photoData !== null && String(photoData).trim() !== '') {
      photo.data = photoData;
    }

    if (Array.isArray(arrows)) {
      delete photo.arrow;
      photo.arrows = arrows.map((a) => mapPhotoArrow(a));
    }

    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Photo updated successfully', item });
  } catch (err) {
    console.error('Error updating assessment photo:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// DELETE /api/assessments/:id/items/:itemId/photos/:photoId - delete photo from assessment item
router.delete('/:id/items/:itemId/photos/:photoId', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    const photoIndex = item.photographs.findIndex(photo => photo._id.toString() === req.params.photoId);
    if (photoIndex === -1) {
      return res.status(404).json({ message: 'Photo not found' });
    }

    item.photographs.splice(photoIndex, 1);
    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Photo deleted successfully', item });
  } catch (err) {
    console.error('Error deleting photo from assessment item:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// PATCH /api/assessments/:id/items/:itemId/photos/:photoId/toggle - toggle photo inclusion in report
router.patch('/:id/items/:itemId/photos/:photoId/toggle', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) {
      return res.status(404).json({ message: 'Photo not found' });
    }

    photo.includeInReport = !photo.includeInReport;
    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Photo inclusion toggled successfully', item });
  } catch (err) {
    console.error('Error toggling photo inclusion:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// PATCH /api/assessments/:id/items/:itemId/photos/:photoId/description - update photo description
router.patch('/:id/items/:itemId/photos/:photoId/description', async (req, res) => {
  try {
    const { description } = req.body;

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) {
      return res.status(404).json({ message: 'Photo not found' });
    }

    photo.description = description !== undefined ? description : photo.description;
    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Photo description updated successfully', item });
  } catch (err) {
    console.error('Error updating photo description:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// Ensure photo has arrows array (migrate legacy single arrow only if it has a real position)
function ensureArrowsArray(photo) {
  if (!photo.arrows) {
    photo.arrows = [];
  }
  const leg = photo.arrow;
  if (leg != null && typeof leg === 'object') {
    const hasPosition = leg.x != null || leg.y != null;
    if (hasPosition) {
      photo.arrows.push({
        x: leg.x ?? 0.5,
        y: leg.y ?? 0.5,
        rotation: leg.rotation ?? 0,
        color: leg.color,
      });
    }
    delete photo.arrow;
  }
}

// POST /api/assessments/:id/items/:itemId/photos/:photoId/arrows - add arrow
router.post('/:id/items/:itemId/photos/:photoId/arrows', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) return res.status(404).json({ message: 'Photo not found' });

    ensureArrowsArray(photo);
    photo.arrows.push(mapPhotoArrow(req.body));
    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.status(201).json({ message: 'Arrow added', item });
  } catch (err) {
    console.error('Error adding arrow:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// PATCH /api/assessments/:id/items/:itemId/photos/:photoId/arrows/:arrowId - update one arrow
router.patch('/:id/items/:itemId/photos/:photoId/arrows/:arrowId', async (req, res) => {
  try {
    const { arrowId } = req.params;

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) return res.status(404).json({ message: 'Photo not found' });

    ensureArrowsArray(photo);
    const arrow = photo.arrows.id(arrowId);
    if (!arrow) return res.status(404).json({ message: 'Arrow not found' });

    applyArrowUpdates(arrow, req.body);

    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Arrow updated', item });
  } catch (err) {
    console.error('Error updating arrow:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// DELETE /api/assessments/:id/items/:itemId/photos/:photoId/arrows/:arrowId - delete one arrow
router.delete('/:id/items/:itemId/photos/:photoId/arrows/:arrowId', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) return res.status(404).json({ message: 'Photo not found' });

    ensureArrowsArray(photo);
    const arrow = photo.arrows.id(req.params.arrowId);
    if (!arrow) return res.status(404).json({ message: 'Arrow not found' });

    photo.arrows.pull(req.params.arrowId);
    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Arrow deleted', item });
  } catch (err) {
    console.error('Error deleting arrow:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// PATCH /api/assessments/:id/items/:itemId/photos/:photoId/arrow - legacy: set/remove single arrow (now maps to arrows array)
router.patch('/:id/items/:itemId/photos/:photoId/arrow', async (req, res) => {
  try {
    const { x, y, rotation, color, arrow } = req.body;

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    const item = job.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Assessment item not found' });

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) return res.status(404).json({ message: 'Photo not found' });

    ensureArrowsArray(photo);
    if (arrow === null) {
      photo.arrows = [];
      delete photo.arrow;
    } else if (x !== undefined || y !== undefined || rotation !== undefined || color !== undefined) {
      const existing = photo.arrows[0] || {};
      photo.arrows = [{
        x: typeof x === 'number' ? x : (existing.x ?? 0.5),
        y: typeof y === 'number' ? y : (existing.y ?? 0.5),
        rotation: typeof rotation === 'number' ? rotation : (existing.rotation ?? -45),
        color: color !== undefined ? color : (existing.color || '#f44336'),
      }];
    }
    item.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Photo arrow updated successfully', item });
  } catch (err) {
    console.error('Error updating photo arrow:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
});

// Soft-delete assessment job (restorable from archived data page)
router.delete('/:id', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    if (job.deletedAt) return res.status(400).json({ message: 'Assessment is already archived' });

    const now = new Date();
    job.deletedAt = new Date();
    await job.save();

    // Archive linked L&D supplied job row (if present).
    // Preferred path is explicit linkage; fallback only when there is exactly one active LD row for the same project.
    let archivedLinkedLdJobs = 0;
    const explicitLinkResult = await ClientSuppliedJob.updateMany(
      {
        supplyType: 'ld',
        linkedAssessmentId: job._id,
        archived: { $ne: true },
      },
      {
        $set: {
          archived: true,
          archivedAt: now,
          updatedAt: now,
        },
      },
    );
    archivedLinkedLdJobs += explicitLinkResult.modifiedCount || 0;

    if (archivedLinkedLdJobs === 0) {
      const fallbackCandidates = await ClientSuppliedJob.find({
        projectId: job.projectId,
        supplyType: 'ld',
        archived: { $ne: true },
      }).select('_id');

      // Guardrail: only auto-link/archive when there is one unambiguous candidate.
      if (fallbackCandidates.length === 1) {
        const fallbackId = fallbackCandidates[0]._id;
        const fallbackResult = await ClientSuppliedJob.updateOne(
          { _id: fallbackId },
          {
            $set: {
              archived: true,
              archivedAt: now,
              updatedAt: now,
              linkedAssessmentId: job._id,
              linkedAssessmentJobType: job.jobType || 'asbestos-assessment',
            },
          },
        );
        archivedLinkedLdJobs += fallbackResult.modifiedCount || 0;
      }
    }

    res.json({ message: 'Assessment job archived', archivedLinkedLdJobs });
  } catch (err) {
    res.status(400).json({ message: 'Failed to delete assessment job', error: err.message });
  }
});

// Restore soft-deleted assessment job
router.patch('/:id/restore', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });
    if (!job.deletedAt) return res.status(400).json({ message: 'Assessment is not archived' });
    job.deletedAt = null;
    await job.save();
    const populated = await AsbestosAssessment.findById(job._id)
      .populate({
        path: 'projectId',
        select: 'projectID name client',
        populate: { path: 'client', select: 'name' },
      })
      .populate('assessorId', 'firstName lastName');
    res.json(populated);
  } catch (err) {
    res.status(400).json({ message: 'Failed to restore assessment job', error: err.message });
  }
});

// POST /api/assessments/:id/upload-analysis-certificate - upload analysis certificate
router.post('/:id/upload-analysis-certificate', async (req, res) => {
  try {
    const { fileData } = req.body;
    if (!fileData) {
      return res.status(400).json({ message: 'File data is required' });
    }

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    job.analysisCertificate = true;
    job.analysisCertificateFile = fileData;
    job.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Analysis certificate uploaded successfully', job });
  } catch (err) {
    res.status(400).json({ message: 'Failed to upload analysis certificate', error: err.message });
  }
});

// POST /api/assessments/:id/upload-site-plan - upload site plan
router.post('/:id/upload-site-plan', async (req, res) => {
  try {
    const { fileData } = req.body;
    if (!fileData) {
      return res.status(400).json({ message: 'File data is required' });
    }

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    job.sitePlan = true;
    job.sitePlanFile = fileData;
    job.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Site plan uploaded successfully', job });
  } catch (err) {
    res.status(400).json({ message: 'Failed to upload site plan', error: err.message });
  }
});

// POST /api/assessments/:id/upload-fibre-analysis-report - upload fibre analysis report
router.post('/:id/upload-fibre-analysis-report', async (req, res) => {
  try {
    const { reportData } = req.body; // Expecting base64 data
    if (!reportData) {
      return res.status(400).json({ message: 'Report data is required' });
    }

    console.log('=== FIBRE ANALYSIS REPORT UPLOAD DEBUG ===');
    console.log('Assessment ID:', req.params.id);
    console.log('Report data length:', reportData.length);
    console.log('Report data type:', typeof reportData);
    console.log('Report data starts with:', reportData.substring(0, 50));
    console.log('Report data ends with:', reportData.substring(reportData.length - 50));
    console.log('Report data middle (100 chars):', reportData.substring(Math.floor(reportData.length / 2) - 50, Math.floor(reportData.length / 2) + 50));
    console.log('=== END UPLOAD DEBUG ===');

    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    console.log('=== BEFORE SAVE DEBUG ===');
    console.log('Found assessment job:', job._id);
    console.log('Previous fibreAnalysisReport field:', job.fibreAnalysisReport ? 'Present' : 'Missing');
    if (job.fibreAnalysisReport) {
      console.log('Previous fibreAnalysisReport length:', job.fibreAnalysisReport.length);
      console.log('Previous fibreAnalysisReport starts with:', job.fibreAnalysisReport.substring(0, 50));
      console.log('Previous fibreAnalysisReport ends with:', job.fibreAnalysisReport.substring(job.fibreAnalysisReport.length - 50));
    }
    console.log('=== END BEFORE SAVE DEBUG ===');

    // Store original data for comparison
    const originalReportData = reportData;
    
    job.fibreAnalysisReport = reportData;
    job.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    
    console.log('=== IMMEDIATELY BEFORE SAVE DEBUG ===');
    console.log('About to save - fibreAnalysisReport length:', job.fibreAnalysisReport.length);
    console.log('About to save - fibreAnalysisReport starts with:', job.fibreAnalysisReport.substring(0, 50));
    console.log('About to save - fibreAnalysisReport ends with:', job.fibreAnalysisReport.substring(job.fibreAnalysisReport.length - 50));
    console.log('Data integrity check - lengths match:', originalReportData.length === job.fibreAnalysisReport.length);
    console.log('Data integrity check - content matches:', originalReportData === job.fibreAnalysisReport);
    console.log('=== END IMMEDIATELY BEFORE SAVE DEBUG ===');
    
    await job.save();

    console.log('=== AFTER SAVE DEBUG ===');
    console.log('Assessment saved successfully');
    console.log('New fibreAnalysisReport field:', job.fibreAnalysisReport ? 'Present' : 'Missing');
    console.log('After save - fibreAnalysisReport length:', job.fibreAnalysisReport.length);
    console.log('After save - fibreAnalysisReport starts with:', job.fibreAnalysisReport.substring(0, 50));
    console.log('After save - fibreAnalysisReport ends with:', job.fibreAnalysisReport.substring(job.fibreAnalysisReport.length - 50));
    
    // Compare with original data
    console.log('=== DATA INTEGRITY COMPARISON ===');
    console.log('Original data length:', originalReportData.length);
    console.log('Stored data length:', job.fibreAnalysisReport.length);
    console.log('Lengths match:', originalReportData.length === job.fibreAnalysisReport.length);
    console.log('Content matches:', originalReportData === job.fibreAnalysisReport);
    if (originalReportData !== job.fibreAnalysisReport) {
      console.log('WARNING: Data corruption detected during save!');
      console.log('First 100 chars match:', originalReportData.substring(0, 100) === job.fibreAnalysisReport.substring(0, 100));
      console.log('Last 100 chars match:', originalReportData.substring(originalReportData.length - 100) === job.fibreAnalysisReport.substring(job.fibreAnalysisReport.length - 100));
    }
    console.log('=== END DATA INTEGRITY COMPARISON ===');

    res.json({ message: 'Fibre analysis report uploaded successfully', job });
  } catch (err) {
    console.error('Error uploading fibre analysis report:', err);
    res.status(400).json({ message: 'Failed to upload fibre analysis report', error: err.message });
  }
});

// DELETE /api/assessments/:id/fibre-analysis-report - remove attached analysis PDF
router.delete('/:id/fibre-analysis-report', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    job.fibreAnalysisReport = undefined;
    job.markModified('fibreAnalysisReport');
    job.updatedAt = new Date();

    if (
      job.jobType === 'lead-assessment' &&
      ['report-ready-for-review', 'complete', 'sample-analysis-complete'].includes(job.status)
    ) {
      job.status = 'samples-with-lab';
    }

    clearAssessmentPdfFields(job);
    await job.save();

    const populated = await AsbestosAssessment.findById(job._id)
      .populate({
        path: 'projectId',
        select: 'projectID name client',
        populate: {
          path: 'client',
          select: 'name contact1Name contact1Email address',
        },
      })
      .populate('assessorId')
      .populate('analyst', 'firstName lastName email')
      .populate('consultantId', 'firstName lastName email');

    res.json({ message: 'Fibre analysis report removed', job: populated });
  } catch (err) {
    res.status(400).json({ message: 'Failed to remove fibre analysis report', error: err.message });
  }
});

// DELETE /api/assessments/:id/analysis-certificate - delete analysis certificate
router.delete('/:id/analysis-certificate', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    job.analysisCertificate = false;
    job.analysisCertificateFile = null;
    job.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Analysis certificate deleted successfully', job });
  } catch (err) {
    res.status(400).json({ message: 'Failed to delete analysis certificate', error: err.message });
  }
});

// DELETE /api/assessments/:id/site-plan - delete site plan
router.delete('/:id/site-plan', async (req, res) => {
  try {
    const job = await AsbestosAssessment.findById(req.params.id);
    if (!job) return res.status(404).json({ message: 'Assessment job not found' });

    job.sitePlan = false;
    job.sitePlanFile = null;
    job.updatedAt = new Date();
    clearAssessmentPdfFields(job);
    await job.save();

    res.json({ message: 'Site plan deleted successfully', job });
  } catch (err) {
    res.status(400).json({ message: 'Failed to delete site plan', error: err.message });
  }
});

// PUT /api/assessments/:id/items/:itemNumber/analysis - update analysis data for a specific assessment item
router.put('/:id/items/:itemNumber/analysis', async (req, res) => {
  try {
    const { id, itemNumber } = req.params;
    const requestData = req.body;
    
    // Extract analysedBy from request body if provided (it's not part of analysisData)
    const requestedAnalystId = requestData.analysedBy;
    
    // Extract analysisData (everything except analysedBy)
    const { analysedBy, ...analysisData } = requestData;
    
    const assessment = await AsbestosAssessment.findById(id);
    if (!assessment) {
      return res.status(404).json({ message: 'Assessment job not found' });
    }
    
    // Find the specific item by itemNumber first, then fall back to array index
    let itemIndex = assessment.items.findIndex(item => item.itemNumber === parseInt(itemNumber));
    
    // If not found by itemNumber, try by array index (itemNumber - 1 for 1-based indexing)
    if (itemIndex === -1 && assessment.items && assessment.items.length > 0) {
      const index = parseInt(itemNumber) - 1;
      if (index >= 0 && index < assessment.items.length) {
        itemIndex = index;
      }
    }
    
    if (itemIndex === -1) {
      return res.status(404).json({ message: 'Assessment item not found' });
    }
    
    // Update the analysis data for the item
    // Respect the isAnalysed value from the request, or default to true if not provided
    const isAnalysed = analysisData.isAnalysed !== undefined ? analysisData.isAnalysed : true;
    
    // Only set analysedBy and analysedAt if the analysis is marked as complete
    const updateData = {
      ...assessment.items[itemIndex].analysisData,
      ...analysisData,
      isAnalysed: isAnalysed
    };
    
    assessment.items[itemIndex].analysisData = updateData;
    
    // Set analysedBy and analysedAt on the item itself if analysis is complete
    // Also set analyst at assessment level (for all samples)
    // Use the analyst from the request body if provided, otherwise use the current user
    const analystId = requestedAnalystId || req.user._id;
    
    if (isAnalysed) {
      assessment.items[itemIndex].analysedBy = analystId;
      assessment.items[itemIndex].analysedAt = analysisData.analysedAt ? new Date(analysisData.analysedAt) : new Date();
      
      // Set analyst at assessment level (for all samples in this job)
      if (analystId) {
        assessment.analyst = analystId;
      }
      
      console.log('Backend - Setting analysedBy:', {
        requestedAnalystId,
        currentUserId: req.user._id,
        finalAnalystId: assessment.items[itemIndex].analysedBy,
        assessmentAnalyst: assessment.analyst,
        isAnalysed
      });
    } else {
      console.log('Backend - Not setting analysedBy because isAnalysed is false:', isAnalysed);
    }
    
    // Update the item's updatedAt timestamp
    assessment.items[itemIndex].updatedAt = new Date();
    
    // Lab completion follows the current primary samples, not referred or visually assessed rows.
    noteLabAnalysisProgress(assessment);

    // If fibre ID report was previously approved, editing analysis data invalidates that approval — require re-approval.
    // Preserve first reportIssueDate / fibreIdReportReference for stable filenames across revisions.
    // Keep assessment-report authorisation and its status; only the fibre certificate is cleared so it can be reattached.
    if (assessment.reportApprovedBy) {
      assessment.reportApprovedBy = undefined;
      assessment.fibreAnalysisReport = undefined;
      assessment.markModified('reportApprovedBy');
      assessment.markModified('fibreAnalysisReport');
      if (
        !isAssessmentReportAuthorised(assessment) &&
        ['report-ready-for-review', 'complete'].includes(assessment.status)
      ) {
        assessment.status = 'sample-analysis-complete';
      }
    }
    
    assessment.updatedAt = new Date();
    clearAssessmentPdfFields(assessment);
    await assessment.save();
    
    // Populate analysedBy before sending response
    const responseItem = assessment.items[itemIndex].toObject();
    if (responseItem.analysedBy) {
      try {
        const User = require('../models/User');
        const user = await User.findById(responseItem.analysedBy).select('firstName lastName email');
        if (user) {
          responseItem.analysedBy = user;
        }
      } catch (populateError) {
        console.error('Error populating analysedBy in response:', populateError);
      }
    }
    
    res.json({ 
      message: 'Analysis data updated successfully', 
      item: responseItem,
      assessmentStatus: assessment.status
    });
    
  } catch (err) {
    res.status(500).json({ message: 'Failed to update analysis data', error: err.message });
  }
});

// GET /api/assessments/:id/chain-of-custody - generate Chain of Custody PDF
router.get('/:id/chain-of-custody', async (req, res) => {
  try {
    console.log('=== CHAIN OF CUSTODY REQUEST START ===');
    console.log('Assessment ID:', req.params.id);
    
    // First, let's test if we can find the assessment
    const assessment = await AsbestosAssessment.findById(req.params.id);
    console.log('Assessment lookup result:', assessment ? 'Found' : 'Not found');
    
    if (!assessment) {
      console.log('Assessment not found');
      return res.status(404).json({ message: 'Assessment job not found' });
    }

    // Now populate the related data
    const populatedAssessment = await AsbestosAssessment.findById(req.params.id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: {
          path: "client",
          select: "name contact1Name contact1Email address"
        }
      })
      .populate('assessorId');
    
    console.log('Populated assessment data:', {
      id: populatedAssessment._id,
      projectId: populatedAssessment.projectId?._id,
      projectName: populatedAssessment.projectId?.name,
      clientName: populatedAssessment.projectId?.client?.name,
      assessorName: populatedAssessment.assessorId ? `${populatedAssessment.assessorId.firstName} ${populatedAssessment.assessorId.lastName}` : 'Unknown'
    });

    // Generate Chain of Custody PDF
    console.log('Generating PDF...');
    const { generateChainOfCustodyPDF } = require('../services/chainOfCustodyService');
    const pdfBuffer = await generateChainOfCustodyPDF(populatedAssessment);
    console.log('PDF generated successfully, size:', pdfBuffer.length);
    
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      buildContentDispositionAttachment(
        buildLDChainOfCustodyFilename({
          projectId: populatedAssessment.projectId?.projectID || 'Unknown',
        })
      )
    );
    res.send(pdfBuffer);
    
    console.log('=== CHAIN OF CUSTODY REQUEST END ===');
    
  } catch (err) {
    console.error('=== CHAIN OF CUSTODY ERROR ===');
    console.error('Error:', err.message);
    console.error('Stack:', err.stack);
    res.status(500).json({ message: 'Failed to generate Chain of Custody PDF', error: err.message });
  }
});

module.exports = router; 