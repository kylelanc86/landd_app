const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const ClientSuppliedJob = require('../models/ClientSuppliedJob');
const Project = require('../models/Project');
const Client = require('../models/Client');
const AsbestosAssessment = require('../models/assessmentTemplates/asbestos/AsbestosAssessment');
const User = require('../models/User');
const { sendMail } = require('../services/mailer');
const {
  notifyAuthorisationRequesterOnApproval,
  getFrontendUrl,
} = require('../services/reportAuthorisationNotificationService');
const auth = require('../middleware/auth');
const checkPermission = require('../middleware/checkPermission');
const {
  buildFibreCountFilename,
  buildFibreIDFilename,
  toReportReference,
} = require('../utils/reportFilenames');
const {
  hasClientSuppliedReportApproval,
  isReportableClientSuppliedJob,
  unarchiveClientSuppliedJobsStuckAfterRevise,
} = require('../utils/clientSuppliedJobStatus');
const {
  readRevisionRequest,
  archiveSupersededPdf,
  rollbackArchive,
  sendRevisionError,
  notifyEmployeeRevision,
  REPORT_LABELS,
  alignReusedRevisionIssueDate,
} = require('../services/reportRevisionService');

/** AsbestosAssessment collection name in Mongo (mongoose default plural, lowercased). */
const ASBESTOS_ASSESSMENT_COLLECTION = 'asbestosassessments';

async function invalidateJobProjectCategories(job) {
  if (!job?.projectId) return;
  try {
    const {
      invalidateReportCategories,
    } = require('../services/projectReportCategoriesService');
    await invalidateReportCategories(job.projectId._id || job.projectId);
  } catch (err) {
    console.error('Error invalidating report categories for client supplied job:', err);
  }
}

/**
 * Pipeline stages: populate project + client, then exclude LD jobs whose linked assessment is soft-deleted.
 * Optional query includeLinkedDeletedAssessments=1|true skips the linked-deleted filter.
 */
function buildClientSuppliedJobListPipeline({
  baseMatch,
  includeLinkedDeletedAssessments,
  summary = false,
}) {
  const pipeline = [{ $match: baseMatch }];

  // Drop chain-of-custody files and sample bodies before lookups. The table only needs
  // project, client, receipt date, status, sample count, and whether analysis is finished.
  if (summary) {
    pipeline.push({
      $project: {
        projectId: 1,
        status: 1,
        jobType: 1,
        supplyType: 1,
        sampleReceiptDate: 1,
        analysisDueDate: 1,
        turnaroundTime: 1,
        sampledBy: 1,
        archived: 1,
        reportApprovedBy: 1,
        reportIssueDate: 1,
        reportViewedAt: 1,
        authorisationRequestedBy: 1,
        linkedAssessmentId: 1,
        createdAt: 1,
        updatedAt: 1,
        sampleCount: { $size: { $ifNull: ['$samples', []] } },
        allSamplesAnalysed: {
          $let: {
            vars: { samples: { $ifNull: ['$samples', []] } },
            in: {
              $and: [
                { $gt: [{ $size: '$$samples' }, 0] },
                {
                  $allElementsTrue: {
                    $map: {
                      input: '$$samples',
                      as: 'sample',
                      in: {
                        $and: [
                          { $eq: ['$$sample.analysisData.isAnalysed', true] },
                          { $ne: [{ $ifNull: ['$$sample.analysedAt', null] }, null] },
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      },
    });
  }

  pipeline.push(
    { $sort: { createdAt: -1 } },
    {
      $lookup: {
        from: 'projects',
        localField: 'projectId',
        foreignField: '_id',
        as: 'projectIdArr',
        pipeline: [{ $project: { projectID: 1, name: 1, client: 1, projectContact: 1, d_Date: 1, createdAt: 1 } }],
      },
    },
    { $unwind: { path: '$projectIdArr', preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: 'clients',
        localField: 'projectIdArr.client',
        foreignField: '_id',
        as: 'clientArr',
        pipeline: [{ $project: { name: 1, contact1Name: 1, contact1Email: 1, address: 1, invoiceEmail: 1 } }],
      },
    },
    {
      $addFields: {
        projectId: {
          $cond: {
            if: { $eq: [{ $ifNull: ['$projectIdArr', null] }, null] },
            then: '$projectId',
            else: {
              _id: '$projectIdArr._id',
              projectID: '$projectIdArr.projectID',
              name: '$projectIdArr.name',
              projectContact: '$projectIdArr.projectContact',
              d_Date: '$projectIdArr.d_Date',
              createdAt: '$projectIdArr.createdAt',
              client: { $arrayElemAt: ['$clientArr', 0] },
            },
          },
        },
      },
    },
    { $project: { projectIdArr: 0, clientArr: 0 } },
  );

  if (!includeLinkedDeletedAssessments) {
    pipeline.push(
      {
        $lookup: {
          from: ASBESTOS_ASSESSMENT_COLLECTION,
          localField: 'linkedAssessmentId',
          foreignField: '_id',
          as: '_linkedAssessment',
          pipeline: [{ $project: { deletedAt: 1 } }],
        },
      },
      {
        $match: {
          $or: [
            { linkedAssessmentId: { $exists: false } },
            { linkedAssessmentId: null },
            { _linkedAssessment: { $size: 0 } },
            { '_linkedAssessment.0.deletedAt': { $in: [null, undefined] } },
          ],
        },
      },
      { $project: { _linkedAssessment: 0 } },
    );
  }

  return pipeline;
}

const LD_STANDALONE_INDEX = 'clientSuppliedJob_ld_table';
const LD_STANDALONE_SELECT = {
  supplyType: 1,
  archived: 1,
  projectId: 1,
  status: 1,
  jobType: 1,
  sampleReceiptDate: 1,
  analysisDueDate: 1,
  reportApprovedBy: 1,
  reportViewedAt: 1,
  authorisationRequestedBy: 1,
  linkedAssessmentId: 1,
};

async function attachLdProjectSummary(jobs) {
  const projectIds = [];
  const seen = new Set();
  for (const job of jobs) {
    if (!job?.projectId) continue;
    const key = String(job.projectId);
    if (seen.has(key)) continue;
    seen.add(key);
    projectIds.push(job.projectId);
  }
  const projects = projectIds.length
    ? await Project.find({ _id: { $in: projectIds } }).select('projectID name client').lean()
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
          client: client ? { _id: client._id, name: client.name } : null,
        },
      ];
    }),
  );
  return jobs.map((job) => ({
    ...job,
    projectId: job.projectId ? projectById.get(String(job.projectId)) || null : null,
  }));
}

/** Index-only standalone L&D rows. Sample counts are loaded by a later request. */
async function loadLdStandaloneSummary() {
  let rows;
  try {
    rows = await ClientSuppliedJob.find({ supplyType: 'ld' })
      .select(LD_STANDALONE_SELECT)
      .hint(LD_STANDALONE_INDEX)
      .lean();
  } catch (err) {
    console.error('L&D standalone index hint failed, falling back:', err.message);
    rows = await ClientSuppliedJob.find({ supplyType: 'ld' })
      .select(LD_STANDALONE_SELECT)
      .lean();
  }
  let openRows = (rows || []).filter((row) => row?.archived !== true);
  const linkedIds = openRows.map((row) => row.linkedAssessmentId).filter(Boolean);
  if (linkedIds.length > 0) {
    const deleted = await AsbestosAssessment.find({
      _id: { $in: linkedIds },
      deletedAt: { $type: 'date' },
    })
      .select('_id')
      .lean();
    const deletedIds = new Set(deleted.map((doc) => String(doc._id)));
    openRows = openRows.filter(
      (row) => !row.linkedAssessmentId || !deletedIds.has(String(row.linkedAssessmentId)),
    );
  }
  return attachLdProjectSummary(openRows);
}

function allSamplesAnalysedExpression() {
  return {
    $let: {
      vars: { samples: { $ifNull: ['$samples', []] } },
      in: {
        $and: [
          { $gt: [{ $size: '$$samples' }, 0] },
          {
            $allElementsTrue: {
              $map: {
                input: '$$samples',
                as: 'sample',
                in: {
                  $and: [
                    { $eq: ['$$sample.analysisData.isAnalysed', true] },
                    { $ne: [{ $ifNull: ['$$sample.analysedAt', null] }, null] },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };
}

// GET /api/client-supplied-jobs - get all client supplied jobs (excludes archived by default)
// Query: supplyType=client | ld — when 'ld', return only L&D supplied (standalone) jobs; when 'client' or omitted, return only client supplied jobs
router.get('/', auth, checkPermission('clientSup.view'), async (req, res) => {
  try {
    const healed = await unarchiveClientSuppliedJobsStuckAfterRevise();
    await Promise.all(
      healed.projectIds.map((projectId) =>
        invalidateJobProjectCategories({ projectId }),
      ),
    );

    // Filter out archived jobs by default
    const filter = { archived: { $ne: true } };
    const supplyType = req.query.supplyType;
    const includeLinkedDeletedAssessments =
      req.query.includeLinkedDeletedAssessments === '1' ||
      req.query.includeLinkedDeletedAssessments === 'true';

    if (supplyType === 'ld') {
      filter.supplyType = 'ld';
    } else {
      // client or omitted: exclude LD jobs so client supplied list is unchanged
      filter.supplyType = { $ne: 'ld' };
    }

    if (supplyType === 'ld') {
      const summary = req.query.summary === '1' || req.query.summary === 'true';
      if (summary) {
        const jobs = await loadLdStandaloneSummary();
        return res.json(jobs);
      }
      const pipeline = buildClientSuppliedJobListPipeline({
        baseMatch: filter,
        includeLinkedDeletedAssessments,
        summary,
      });
      const jobs = await ClientSuppliedJob.aggregate(pipeline);
      return res.json(jobs);
    }

    const jobs = await ClientSuppliedJob.find(filter)
      .populate({
        path: 'projectId',
        select: 'name projectID d_Date createdAt projectContact',
        populate: {
          path: 'client',
          select: 'name contact1Name contact1Email address invoiceEmail'
        }
      })
      .sort({ createdAt: -1 });

    res.json(jobs);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch client supplied jobs', error: err.message });
  }
});

// GET /api/client-supplied-jobs/by-project/:projectId - get jobs by project
router.get('/by-project/:projectId', auth, checkPermission('clientSup.view'), async (req, res) => {
  try {
    const { projectId } = req.params;
    const includeArchived = req.query.includeArchived === '1' || req.query.includeArchived === 'true';
    const includeLinkedDeletedAssessments =
      req.query.includeLinkedDeletedAssessments === '1' ||
      req.query.includeLinkedDeletedAssessments === 'true';
    
    console.log('Fetching client supplied jobs by project:', projectId);

    const healed = await unarchiveClientSuppliedJobsStuckAfterRevise(projectId);
    await Promise.all(
      healed.projectIds.map((id) => invalidateJobProjectCategories({ projectId: id })),
    );

    const filter = { projectId };
    if (!includeArchived) {
      filter.archived = { $ne: true };
    }

    const pipeline = buildClientSuppliedJobListPipeline({
      baseMatch: filter,
      includeLinkedDeletedAssessments,
    });
    const jobs = await ClientSuppliedJob.aggregate(pipeline);
    
    console.log(`Found ${jobs.length} client supplied jobs for project ${projectId}`);
    
    res.json({
      data: jobs,
      count: jobs.length,
      projectId
    });
  } catch (err) {
    console.error('Error fetching client supplied jobs by project:', err);
    res.status(500).json({ 
      message: 'Failed to fetch client supplied jobs by project', 
      error: err.message 
    });
  }
});

// POST /api/client-supplied-jobs/sample-counts - sample totals after the table is shown
router.post('/sample-counts', auth, checkPermission('clientSup.view'), async (req, res) => {
  try {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = rawIds
      .map((id) => String(id))
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .slice(0, 500)
      .map((id) => new mongoose.Types.ObjectId(id));
    if (ids.length === 0) return res.json([]);
    const rows = await ClientSuppliedJob.aggregate([
      { $match: { _id: { $in: ids } } },
      {
        $project: {
          sampleCount: { $size: { $ifNull: ['$samples', []] } },
          allSamplesAnalysed: allSamplesAnalysedExpression(),
        },
      },
    ]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: 'Failed to count samples', error: err.message });
  }
});

// GET /api/client-supplied-jobs/:id - get single job
router.get('/:id', auth, checkPermission('clientSup.view'), async (req, res) => {
  try {
    const job = await ClientSuppliedJob.findById(req.params.id)
      .populate({
        path: 'projectId',
        select: 'name projectID d_Date createdAt projectContact',
        populate: {
          path: 'client',
          select: 'name contact1Name contact1Email address invoiceEmail'
        }
      });
    
    if (!job) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    await alignReusedRevisionIssueDate(job);

    res.json(job);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch client supplied job', error: err.message });
  }
});

// POST /api/client-supplied-jobs - create new job
router.post('/', auth, checkPermission('clientSup.create'), async (req, res) => {
  try {
    const { projectId, jobType, sampleReceiptDate, sampleCount, turnaroundTime, analysisDueDate, supplyType, sampledBy } = req.body;
    
    console.log('Creating client supplied job with data:', { projectId, jobType, sampleReceiptDate, sampleCount, turnaroundTime, analysisDueDate });
    
    if (!projectId) {
      return res.status(400).json({ 
        message: 'projectId is required' 
      });
    }

    // Validate projectId is a valid MongoDB ObjectId
    if (!require('mongoose').Types.ObjectId.isValid(projectId)) {
      return res.status(400).json({ 
        message: 'Invalid projectId format. Must be a valid MongoDB ObjectId.' 
      });
    }

    // Verify project exists
    const project = await Project.findById(projectId);
    if (!project) {
      return res.status(400).json({ 
        message: 'Project not found with the provided projectId' 
      });
    }
    
    // Validate jobType if provided
    if (jobType && jobType !== 'Fibre ID' && jobType !== 'Fibre Count') {
      return res.status(400).json({ 
        message: 'Invalid jobType. Must be either "Fibre ID" or "Fibre Count"' 
      });
    }
    
    const jobData = {
      projectId
    };
    
    // Only add jobType if provided (for backward compatibility)
    if (jobType) {
      jobData.jobType = jobType;
    }
    
    // Add sample receipt date if provided (and not empty)
    if (sampleReceiptDate && sampleReceiptDate !== '' && sampleReceiptDate.trim() !== '') {
      const receiptDate = new Date(sampleReceiptDate);
      if (isNaN(receiptDate.getTime())) {
        return res.status(400).json({ 
          message: 'Invalid sampleReceiptDate format. Please use a valid date.' 
        });
      }
      jobData.sampleReceiptDate = receiptDate;
    }
    
    // Add sample count if provided (explicitly set, not just undefined/null)
    // Only validate and set if it's actually provided in the request
    if (sampleCount !== undefined && sampleCount !== null && sampleCount !== '') {
      const count = parseInt(sampleCount, 10);
      if (isNaN(count) || count < 0) {
        return res.status(400).json({ 
          message: 'Invalid sampleCount. Must be a non-negative integer.' 
        });
      }
      jobData.sampleCount = count;
    }
    // If not provided, the model default (0) will be used

    // Add turnaround time if provided
    if (turnaroundTime !== undefined && turnaroundTime !== null && String(turnaroundTime).trim() !== '') {
      jobData.turnaroundTime = String(turnaroundTime).trim();
    }

    // Add analysis due date if provided
    if (analysisDueDate) {
      const dueDate = new Date(analysisDueDate);
      if (!isNaN(dueDate.getTime())) {
        jobData.analysisDueDate = dueDate;
      }
    }

    // Add sampled-by value (used by standalone L&D supplied Fibre ID reports)
    if (sampledBy !== undefined && sampledBy !== null && String(sampledBy).trim() !== '') {
      jobData.sampledBy = String(sampledBy).trim();
    }

    // L&D supplied jobs (standalone, no asbestos/residential link)
    if (supplyType === 'ld') {
      jobData.supplyType = 'ld';
    }
    
    console.log('Creating job with data:', jobData);
    
    // Job number is optional - only generate if needed for reports
    // For now, we'll skip it to avoid race conditions and complexity
    // Reports can use project ID + job _id instead
    
    const job = new ClientSuppliedJob(jobData);
    
    try {
      await job.save();
      console.log('Job created successfully:', job._id);
    } catch (saveError) {
      console.error('Error saving job:', saveError);
      throw saveError;
    }
    
    // Update the project's reports_present field to true
    if (job.projectId) {
      try {
        const projectId = job.projectId._id || job.projectId;
        await Project.findByIdAndUpdate(
          projectId,
          { reports_present: true }
        );
        console.log(`Updated project ${projectId} reports_present to true due to client supplied job creation`);
      } catch (error) {
        console.error("Error updating project reports_present field:", error);
        // Don't fail the main request if project update fails
      }
    }
    
    try {
      const populatedJob = await ClientSuppliedJob.findById(job._id)
        .populate({
          path: 'projectId',
          select: 'name projectID d_Date createdAt',
          populate: {
            path: 'client',
            select: 'name contact1Name contact1Email address'
          }
        });
      
      if (!populatedJob) {
        throw new Error('Failed to retrieve created job');
      }
      
      console.log('Job populated successfully, sending response');
      res.status(201).json(populatedJob);
    } catch (populateError) {
      console.error('Error populating job:', populateError);
      // If population fails, still return the job without population
      res.status(201).json(job);
    }
  } catch (err) {
    console.error('Error in create job route:', err);
    const errorMessage = err.message || 'Failed to create client supplied job';
    const statusCode = err.message?.includes('already exists') || err.message?.includes('unique') ? 409 : 400;
    res.status(statusCode).json({ 
      message: errorMessage,
      error: err.message 
    });
  }
});

// PUT /api/client-supplied-jobs/:id - update job
router.put('/:id', auth, checkPermission('clientSup.edit'), async (req, res) => {
  try {
    const existing = await ClientSuppliedJob.findById(req.params.id).select(
      'reportIssueDate reportReference reportApprovedBy projectId',
    );
    if (!existing) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    const updatePayload = { ...req.body, updatedAt: new Date() };
    // Preserve first authorisation date / frozen report reference across edits.
    if (existing.reportIssueDate) {
      delete updatePayload.reportIssueDate;
    }
    if (existing.reportReference) {
      delete updatePayload.reportReference;
    }

    const approvalCleared =
      hasClientSuppliedReportApproval(existing) &&
      Object.prototype.hasOwnProperty.call(req.body, 'reportApprovedBy') &&
      !hasClientSuppliedReportApproval(req.body);

    const job = await ClientSuppliedJob.findByIdAndUpdate(
      req.params.id,
      updatePayload,
      { new: true }
    )
    .populate({
      path: 'projectId',
      select: 'name projectID d_Date createdAt',
      populate: {
        path: 'client',
        select: 'name contact1Name contact1Email'
      }
    });
    
    if (!job) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    if (approvalCleared) {
      await invalidateJobProjectCategories(job);
    }
    
    res.json(job);
  } catch (err) {
    res.status(400).json({ message: 'Failed to update client supplied job', error: err.message });
  }
});

// PUT /api/client-supplied-jobs/:id/archive - archive job
router.put('/:id/archive', auth, checkPermission('clientSup.edit'), async (req, res) => {
  try {
    const existing = await ClientSuppliedJob.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    if (!isReportableClientSuppliedJob(existing)) {
      return res.status(400).json({
        message: 'Job must be authorised before it can be closed',
      });
    }

    existing.archived = true;
    existing.archivedAt = new Date();
    existing.updatedAt = new Date();
    await existing.save();

    res.json({ message: 'Job archived successfully', job: existing });
  } catch (err) {
    res.status(500).json({ message: 'Failed to archive job', error: err.message });
  }
});

// POST /api/client-supplied-jobs/:id/revise-report — from Project Reports
router.post('/:id/revise-report', auth, checkPermission('clientSup.edit'), async (req, res) => {
  let archive = null;
  let saved = false;
  try {
    const job = await ClientSuppliedJob.findById(req.params.id);
    if (!job) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    const stuckAfterClose =
      job.archived === true &&
      job.status === 'Analysis Complete' &&
      !hasClientSuppliedReportApproval(job);

    if (!isReportableClientSuppliedJob(job) && !stuckAfterClose) {
      return res.status(400).json({
        message:
          'This report cannot be revised from Project Reports. It must be authorised.',
        unchanged: true,
      });
    }

    await alignReusedRevisionIssueDate(job);

    const request = readRevisionRequest(req);
    const reportType = job.jobType === 'Fibre Count' ? 'fibre_count' : 'fibre_id';
    const currentRevision = typeof job.revision === 'number' ? job.revision : 0;
    if (!request.informal) {
      archive = await archiveSupersededPdf({
        reportType,
        reportId: job._id,
        reportKey: reportType,
        projectId: job.projectId,
        currentRevision,
        reason: request.reason,
        revisedBy: req.user._id || req.user.id,
        pdfBuffer: request.pdfBuffer,
        filename: request.filename,
        issuedAt: job.reportIssueDate,
        approvedBy: job.reportApprovedBy,
      });
    }

    if (!request.informal) {
      job.revision = currentRevision + 1;
    }
    job.status = 'Analysis Complete';
    job.reportApprovedBy = undefined;
    job.markModified('reportApprovedBy');
    // Clear only this version's issue date. reportReference stays so the filename
    // keeps the first issue date; the next authorisation stamps a new version date.
    job.reportIssueDate = undefined;
    job.markModified('reportIssueDate');
    job.authorisationRequestedBy = undefined;
    job.authorisationRequestedByEmail = undefined;
    job.markModified('authorisationRequestedBy');
    job.archived = false;
    job.archivedAt = undefined;
    job.markModified('archived');
    job.markModified('archivedAt');
    job.updatedAt = new Date();
    await job.save();
    saved = true;
    await ClientSuppliedJob.updateOne(
      { _id: job._id },
      {
        $unset: {
          reportApprovedBy: 1,
          archivedAt: 1,
          authorisationRequestedBy: 1,
          authorisationRequestedByEmail: 1,
          reportViewedAt: 1,
          reportIssueDate: 1,
        },
      },
    );

    await invalidateJobProjectCategories(job);

    const populated = await ClientSuppliedJob.findById(job._id).populate({
      path: 'projectId',
      select: 'name projectID d_Date createdAt',
      populate: {
        path: 'client',
        select: 'name contact1Name contact1Email',
      },
    });

    const jobType = job.jobType === 'Fibre Count' ? 'Fibre Count' : 'Fibre ID';
    const notificationWarning = request.informal
      ? null
      : await notifyEmployeeRevision({
          user: req.user,
          projectId: job.projectId,
          reportLabel: REPORT_LABELS[reportType],
          revisionNumber: currentRevision + 1,
          reason: request.reason,
        });
    res.json({
      message: request.informal
        ? `${jobType} report reopened for editing without a new revision. Re-authorise when ready.`
        : `${jobType} report reopened for editing. The job is back on the Fibre ID jobs list — re-authorise when ready.`,
      notificationWarning,
      job: populated,
    });
  } catch (err) {
    if (!saved) await rollbackArchive(archive);
    return sendRevisionError(res, err);
  }
});

// DELETE /api/client-supplied-jobs/:id - delete job
router.delete('/:id', auth, checkPermission('clientSup.delete'), async (req, res) => {
  try {
    const job = await ClientSuppliedJob.findByIdAndDelete(req.params.id);
    
    if (!job) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    await invalidateJobProjectCategories(job);
    
    // Samples are now embedded in the job, so they'll be deleted automatically
    
    res.json({ message: 'Client supplied job deleted successfully' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete client supplied job', error: err.message });
  }
});

// POST /api/client-supplied-jobs/:id/send-for-approval - send approval request emails
router.post('/:id/send-for-approval', auth, checkPermission('clientSup.edit'), async (req, res) => {
  try {
    const job = await ClientSuppliedJob.findById(req.params.id)
      .populate({
        path: 'projectId',
        select: 'name projectID',
        populate: {
          path: 'client',
          select: 'name'
        }
      });

    if (!job) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    // Check if job is ready for approval
    if (job.status !== 'Analysis Complete') {
      return res.status(400).json({ message: 'Job must be finalized before sending for approval' });
    }

    if (job.reportApprovedBy) {
      return res.status(400).json({ message: 'Report has already been approved' });
    }

    // Get all users with lab signatory approval
    const signatoryUsers = await User.find({
      labSignatory: true,
      isActive: true
    }).select('firstName lastName email');

    if (signatoryUsers.length === 0) {
      return res.status(400).json({ message: 'No lab signatory users found' });
    }

    // Get the requesting user from request (if available)
    const requesterName = req.user?.firstName && req.user?.lastName
      ? `${req.user.firstName} ${req.user.lastName}`
      : 'A user';

    const projectName = job.projectId?.name || 'Unknown Project';
    const projectID = job.projectId?.projectID || 'N/A';
    const jobType = job.jobType || 'Analysis';
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    const basePath = '/client-supplied';
    const jobUrl = `${frontendUrl}${basePath}`;

    // Send email to all signatory users
    const emailPromises = signatoryUsers.map(async (user) => {
      try {
        await sendMail({
          to: user.email,
          subject: `Report Approval Required - ${projectID}: ${jobType} Report`,
          text: `
A ${jobType} report is ready for approval.

Project: ${projectName} (${projectID})
Job Type: ${jobType}
Requested by: ${requesterName}

Please review and approve the report at: ${jobUrl}
          `,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
              <div style="margin-bottom: 30px;">
                <h1 style="color: rgb(25, 138, 44); font-size: 24px; margin: 0; padding: 0;">L&D Consulting App</h1>
              </div>
              <div style="color: #333; line-height: 1.6;">
                <h2 style="color: rgb(25, 138, 44); margin-bottom: 20px;">Report Approval Required</h2>
                <p>Hello ${user.firstName},</p>
                <p>A ${jobType} report is ready for your approval:</p>
                <div style="background-color: #f5f5f5; padding: 15px; border-radius: 4px; margin: 20px 0;">
                  <p style="margin: 5px 0;"><strong>Project:</strong> ${projectName}</p>
                  <p style="margin: 5px 0;"><strong>Project ID:</strong> ${projectID}</p>
                  <p style="margin: 5px 0;"><strong>Job Type:</strong> ${jobType}</p>
                  <p style="margin: 5px 0;"><strong>Requested by:</strong> ${requesterName}</p>
                </div>
                <div style="text-align: center; margin: 30px 0;">
                  <a href="${jobUrl}" style="background-color: rgb(25, 138, 44); color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Review Report</a>
                </div>
                <p>Please review and approve the report at your earliest convenience.</p>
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
      message: `Approval request emails sent successfully to ${signatoryUsers.length} signatory user(s)`,
      recipients: signatoryUsers.map(u => ({ email: u.email, name: `${u.firstName} ${u.lastName}` }))
    });
  } catch (err) {
    console.error('Error sending approval request emails:', err);
    res.status(500).json({ message: 'Failed to send approval request emails', error: err.message });
  }
});

// POST /api/client-supplied-jobs/:id/authorise - authorise report
router.post('/:id/authorise', auth, checkPermission('clientSup.edit'), async (req, res) => {
  try {
    const job = await ClientSuppliedJob.findById(req.params.id)
      .populate({
        path: 'projectId',
        select: 'name projectID',
        populate: {
          path: 'client',
          select: 'name'
        }
      });

    if (!job) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    if (job.status !== 'Analysis Complete') {
      return res.status(400).json({
        message: 'Job must be finalized before authorising the report'
      });
    }

    if (job.reportApprovedBy) {
      return res.status(400).json({
        message: 'Report has already been authorised'
      });
    }

    const wasAlreadyAuthorised = Boolean(job.reportApprovedBy);
    const approver =
      req.user?.firstName && req.user?.lastName
        ? `${req.user.firstName} ${req.user.lastName}`
        : req.user?.email || 'Unknown';

    job.reportApprovedBy = approver;
    const revision = typeof job.revision === 'number' ? job.revision : 0;
    const previousIssueDate = job.reportIssueDate || null;
    // Revision 0 can keep a date already stored. Each later revision is issued
    // on the day it is authorised, not on the original report date.
    if (!previousIssueDate || revision > 0) {
      job.reportIssueDate = new Date();
    }
    job.status = 'Completed';
    job.updatedAt = new Date();

    if (!job.reportReference) {
      const projectName = job.projectId?.name || 'Unknown';
      const projectID = job.projectId?.projectID || 'Unknown';
      const builder =
        job.jobType === 'Fibre Count'
          ? buildFibreCountFilename
          : buildFibreIDFilename;
      // Keep the first issue date in the filename when a later revision is
      // authorised after the frozen reference was lost.
      const referenceDate =
        revision > 0 && previousIssueDate ? previousIssueDate : job.reportIssueDate;
      job.reportReference = toReportReference(
        builder({
          projectId: projectID,
          siteName: projectName,
          reportIssueDate: referenceDate,
          includeRevision: false,
          includeExtension: false,
        }),
      );
    }

    const updatedJob = await job.save();

    try {
      const {
        addReportCategories,
        REPORT_CATEGORIES,
      } = require('../services/projectReportCategoriesService');
      const category =
        job.jobType === 'Fibre Count'
          ? REPORT_CATEGORIES.FIBRE_COUNT
          : job.jobType === 'Fibre ID'
            ? REPORT_CATEGORIES.FIBRE_ID
            : null;
      if (category) {
        await addReportCategories(job.projectId?._id || job.projectId, category);
      }
    } catch (err) {
      console.error('Error updating report categories for client supplied job:', err);
    }

    const projectName = job.projectId?.name || 'Unknown Project';
    const projectID = job.projectId?.projectID || 'N/A';
    const jobType = job.jobType || 'Analysis';

    await notifyAuthorisationRequesterOnApproval({
      authorisationRequestedBy: updatedJob.authorisationRequestedBy,
      wasAlreadyAuthorised,
      isNowAuthorised: Boolean(updatedJob.reportApprovedBy),
      approverName: approver,
      reportTypeLabel: `Client supplied ${jobType} report`,
      subjectIdentifier: projectID,
      details: [
        { label: 'Project', value: `${projectName} (${projectID})` },
        { label: 'Job type', value: jobType },
      ],
      viewUrl: `${getFrontendUrl()}/client-supplied`,
    });


    res.json(updatedJob);
  } catch (err) {
    console.error('Error authorising report:', err);
    res.status(500).json({ message: 'Failed to authorise report', error: err.message });
  }
});

// POST /api/client-supplied-jobs/:id/send-for-authorisation - send authorisation request emails
router.post('/:id/send-for-authorisation', auth, checkPermission('clientSup.edit'), async (req, res) => {
  try {
    const job = await ClientSuppliedJob.findById(req.params.id)
      .populate({
        path: 'projectId',
        select: 'name projectID',
        populate: {
          path: 'client',
          select: 'name'
        }
      });

    if (!job) {
      return res.status(404).json({ message: 'Client supplied job not found' });
    }

    if (job.status !== 'Analysis Complete') {
      return res.status(400).json({
        message: 'Job must be finalized before sending for authorisation'
      });
    }

    if (job.reportApprovedBy) {
      return res.status(400).json({
        message: 'Report has already been authorised'
      });
    }

    // Get all users with lab signatory approval (fibre ID authorisation is done by lab signatories)
    const labSignatoryUsers = await User.find({
      labSignatory: true,
      isActive: true
    }).select('firstName lastName email');

    if (labSignatoryUsers.length === 0) {
      return res.status(400).json({
        message: 'No lab signatory users found'
      });
    }

    const requesterName =
      req.user?.firstName && req.user?.lastName
        ? `${req.user.firstName} ${req.user.lastName}`
        : req.user?.email || 'A user';

    // Store who requested authorisation
    job.authorisationRequestedBy = req.user._id;
    job.authorisationRequestedByEmail = req.user.email;
    await job.save();

    const projectName = job.projectId?.name || 'Unknown Project';
    const projectID = job.projectId?.projectID || 'N/A';
    const jobType = job.jobType || 'Analysis';
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    const basePath = '/client-supplied';
    const jobUrl = `${frontendUrl}${basePath}`;

    // Send email to all lab signatory users
    const emailPromises = labSignatoryUsers.map(async (user) => {
      try {
        await sendMail({
          to: user.email,
          subject: `Report Authorisation Required - ${projectID}: ${jobType} Report`,
          text: `
A ${jobType} report is ready for authorisation.

Project: ${projectName} (${projectID})
Job Type: ${jobType}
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
                <p>A ${jobType} report is ready for your authorisation:</p>
                <div style="background-color: #f5f5f5; padding: 15px; border-radius: 4px; margin: 20px 0;">
                  <p style="margin: 5px 0;"><strong>Project:</strong> ${projectName}</p>
                  <p style="margin: 5px 0;"><strong>Project ID:</strong> ${projectID}</p>
                  <p style="margin: 5px 0;"><strong>Job Type:</strong> ${jobType}</p>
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
      message: `Authorisation request emails sent successfully to ${labSignatoryUsers.length} lab signatory user(s)`,
      recipients: labSignatoryUsers.map(u => ({ email: u.email, name: `${u.firstName} ${u.lastName}` }))
    });
  } catch (err) {
    console.error('Error sending authorisation request emails:', err);
    res.status(500).json({ message: 'Failed to send authorisation request emails', error: err.message });
  }
});


module.exports = router; 