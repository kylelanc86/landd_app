const express = require('express');
const router = express.Router();
const Shift = require('../models/Shift');
const Sample = require('../models/Sample');
const Project = require('../models/Project');
const User = require('../models/User');
const Client = require('../models/Client');
const auth = require('../middleware/auth');
const checkPermission = require('../middleware/checkPermission');
const mongoose = require('mongoose');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const fileUpload = require('express-fileupload');
const {
  syncAirMonitoringForJob,
} = require("../services/asbestosRemovalJobSyncService");
const { sendMail } = require("../services/mailer");
const { formatDateSydney } = require("../utils/dateUtils");
const {
  notifyShiftAuthorisationRequesterOnApproval,
} = require("../services/reportAuthorisationNotificationService");
const { buildContentDispositionAttachment } = require('../utils/contentDisposition');
const {
  buildLDChainOfCustodyFilename,
  buildAsbestosAirMonitoringFilename,
  buildLeadAirMonitoringFilename,
  toReportReference,
} = require('../utils/reportFilenames');
const AsbestosRemovalJob = require('../models/AsbestosRemovalJob');
const LeadRemovalJob = require('../models/LeadRemovalJob');
const {
  hasNonEmptyApproval,
  reopenRemovalJob,
  invalidateProjectReportCategories,
} = require('../utils/reportReviseHelpers');
const {
  readRevisionRequest,
  archiveSupersededPdf,
  rollbackArchive,
  sendRevisionError,
  notifyEmployeeRevision,
  REPORT_LABELS,
} = require('../services/reportRevisionService');

async function freezeShiftReportReference(shift) {
  const issueDate = shift.reportIssueDate || new Date();
  if (!shift.reportIssueDate) {
    shift.reportIssueDate = issueDate;
  }

  const parsedIssueDate = new Date(issueDate);
  const jobId = shift.job?._id || shift.job;
  const isLead = shift.jobModel === 'LeadRemovalJob';
  let projectIdValue = null;
  let projectID = 'Unknown';
  let siteName = 'Unknown';
  let sequenceNumber = 1;

  if (!jobId) {
    return;
  }

  if (isLead) {
    const removalJob = await LeadRemovalJob.findById(jobId)
      .select('projectId projectName')
      .lean();
    projectIdValue = removalJob?.projectId || null;
    siteName = removalJob?.projectName || 'Unknown';
  } else {
    const removalJob = await AsbestosRemovalJob.findById(jobId)
      .select('projectId')
      .lean();
    projectIdValue = removalJob?.projectId || null;
  }

  if (!projectIdValue) {
    return;
  }

  const project = await Project.findById(projectIdValue)
    .select('projectID name')
    .lean();
  if (project?.projectID) projectID = project.projectID;
  if (!isLead && project?.name) {
    siteName = project.name;
  } else if (isLead && project?.name && siteName === 'Unknown') {
    siteName = project.name;
  }

  if (!Number.isNaN(parsedIssueDate.getTime())) {
    const startOfDay = new Date(parsedIssueDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(parsedIssueDate);
    endOfDay.setHours(23, 59, 59, 999);

    const JobModel = isLead ? LeadRemovalJob : AsbestosRemovalJob;
    const sameDayJobs = await JobModel.find({ projectId: projectIdValue })
      .select('_id')
      .lean();
    const jobIds = sameDayJobs.map((j) => j._id);

    const jobModelQuery = isLead
      ? { jobModel: 'LeadRemovalJob' }
      : {
          $or: [
            { jobModel: 'AsbestosRemovalJob' },
            { jobModel: null },
            { jobModel: { $exists: false } },
          ],
        };

    const sameDayShifts = await Shift.find({
      job: { $in: jobIds },
      reportIssueDate: { $gte: startOfDay, $lte: endOfDay },
      reportApprovedBy: { $exists: true, $nin: [null, ''] },
      $and: [
        jobModelQuery,
        { $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }] },
      ],
    })
      .select('_id createdAt')
      .sort({ createdAt: 1 })
      .lean();

    const ids = sameDayShifts.map((s) => String(s._id));
    if (!ids.includes(String(shift._id))) {
      sameDayShifts.push({
        _id: shift._id,
        createdAt: shift.createdAt,
      });
      sameDayShifts.sort(
        (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0),
      );
    }
    const idx = sameDayShifts.findIndex(
      (s) => String(s._id) === String(shift._id),
    );
    if (idx >= 0) sequenceNumber = idx + 1;
  }

  const filenameBuilder = isLead
    ? buildLeadAirMonitoringFilename
    : buildAsbestosAirMonitoringFilename;

  shift.sequenceNumber = sequenceNumber;
  shift.reportReference = toReportReference(
    filenameBuilder({
      projectId: projectID,
      siteName,
      reportIssueDate: issueDate,
      sequenceNumber,
      includeRevision: false,
      includeExtension: false,
    }),
  );
}

const MAX_ANALYSIS_REPORT_FILES = 10;
const MAX_ANALYSIS_REPORT_RAW_BYTES = 5 * 1024 * 1024; // 5MB per file
const MAX_ANALYSIS_REPORTS_TOTAL_RAW_BYTES = 12 * 1024 * 1024; // stay under MongoDB 16MB doc limit

function normalizeUploadedFiles(filesInput) {
  if (!filesInput) return [];
  return Array.isArray(filesInput) ? filesInput : [filesInput];
}

function getShiftAnalysisReportEntries(shift) {
  if (!shift) return [];
  if (Array.isArray(shift.analysisReports) && shift.analysisReports.length > 0) {
    return shift.analysisReports;
  }
  if (shift.analysisReportData) {
    return [
      {
        _id: 'legacy',
        originalName: shift.analysisReportOriginalName || 'analysis-report.pdf',
        data: shift.analysisReportData,
      },
    ];
  }
  return [];
}

function validatePdfUpload(file) {
  if (!file) return 'Missing file';
  if (!file.mimetype || !file.mimetype.toLowerCase().includes('pdf')) {
    return 'File must be a PDF';
  }
  if (file.size > MAX_ANALYSIS_REPORT_RAW_BYTES) {
    return `File too large. Maximum supported PDF size is ${MAX_ANALYSIS_REPORT_RAW_BYTES / (1024 * 1024)}MB per file.`;
  }
  return null;
}

function bufferFromUpload(file) {
  return Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data || []);
}

async function mergePdfBuffers(buffers) {
  if (!buffers.length) return null;
  if (buffers.length === 1) return buffers[0];
  const { PDFDocument } = require('pdf-lib');
  const mergedDoc = await PDFDocument.create();
  for (const buf of buffers) {
    const doc = await PDFDocument.load(buf);
    const pages = await mergedDoc.copyPages(doc, doc.getPageIndices());
    pages.forEach((p) => mergedDoc.addPage(p));
  }
  return Buffer.from(await mergedDoc.save());
}

function syncLegacyAnalysisReportFields(shift, reports) {
  if (reports.length > 0) {
    shift.analysisReportPath = 'db:analysis-report';
    shift.analysisReportOriginalName = reports[0].originalName;
    shift.analysisReportData = undefined;
  } else {
    shift.analysisReportPath = undefined;
    shift.analysisReportOriginalName = undefined;
    shift.analysisReportData = undefined;
  }
}

// Exclude soft-deleted shifts from list queries (restorable from archived data page)
const notDeletedShiftFilter = {
  $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
};

// Debug middleware removed
router.use((req, res, next) => {
  next();
});

// File upload for analysis report (lead)
router.use(fileUpload({
  limits: { fileSize: 20 * 1024 * 1024 },
  abortOnLimit: true,
  responseOnLimit: 'File size limit (20MB) exceeded',
}));

// Get all shifts (excludes soft-deleted)
router.get('/', auth, checkPermission(['jobs.view']), async (req, res) => {
  try {
    const shifts = await Shift.find(notDeletedShiftFilter)
      .populate('job')
      .populate('samples');
    res.json(shifts);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get shifts by job ID (supports both AsbestosRemovalJob and LeadRemovalJob; returns only shifts for that job type)
router.get('/job/:jobId', auth, checkPermission(['jobs.view']), async (req, res) => {
  try {
    const AsbestosRemovalJob = require('../models/AsbestosRemovalJob');
    const LeadRemovalJob = require('../models/LeadRemovalJob');
    const jobId = req.params.jobId;

    const asbestosJob = await AsbestosRemovalJob.findById(jobId).lean();
    const leadJob = await LeadRemovalJob.findById(jobId).lean();

    let jobModel = null;
    if (asbestosJob) jobModel = 'AsbestosRemovalJob';
    else if (leadJob) jobModel = 'LeadRemovalJob';

    if (!jobModel) {
      return res.status(404).json({ message: 'Job not found' });
    }

    const shiftFilter = { job: jobId, jobModel, ...notDeletedShiftFilter };
    const shifts = await Shift.find(shiftFilter)
      .populate({
        path: 'job',
        select: 'projectId projectName client asbestosRemovalist leadAbatementContractor status',
        populate: {
          path: 'projectId',
          select: 'projectID name'
        }
      })
      .populate('samples');
    
    res.json(shifts);
  } catch (error) {
    res.status(500).json({ 
      message: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
});

// Get shifts by multiple job IDs (excludes soft-deleted)
router.post('/jobs', auth, checkPermission(['jobs.view']), async (req, res) => {
  try {
    const { jobIds } = req.body;
    const shifts = await Shift.find({
      job: { $in: jobIds },
      ...notDeletedShiftFilter,
    })
      .populate('job')
      .populate('samples');
    res.json(shifts);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Proxy endpoint for Google Maps Static API to avoid CORS issues
router.get('/proxy-static-map', auth, checkPermission(['jobs.view']), async (req, res) => {
  try {
    const { url, crop } = req.query;
    
    if (!url) {
      return res.status(400).json({ message: 'URL parameter is required' });
    }

    // Validate that it's a Google Maps Static API URL
    if (!url.includes('maps.googleapis.com/maps/api/staticmap')) {
      return res.status(400).json({ message: 'Invalid URL - must be Google Maps Static API' });
    }

    const response = await axios.get(url, {
      responseType: 'arraybuffer',
      headers: {
        'User-Agent': 'LandD-App/1.0'
      }
    });

    // Check if the response is actually an image
    if (response.data.length < 1000) {
      // Likely an error response, let's see what it contains
      const errorText = Buffer.from(response.data).toString('utf-8');
      return res.status(400).json({ 
        message: 'Google Maps API returned error response',
        error: errorText 
      });
    }

    let imageBuffer = response.data;

    // If crop is requested, crop the bottom portion to remove Google footer
    if (crop === 'true') {
      try {
        const sharp = require('sharp');
        // Get image metadata to determine actual size
        const metadata = await sharp(response.data).metadata();
        
        // Crop the bottom ~20% to remove Google footer/watermark
        const cropHeight = Math.floor(metadata.height * 0.8);
        
        imageBuffer = await sharp(response.data)
          .extract({ left: 0, top: 0, width: metadata.width, height: cropHeight })
          .toBuffer();
      } catch (cropError) {
        console.error('Error cropping image:', cropError);
        console.error('Crop error details:', cropError.message);
        // If cropping fails, return original image
      }
    }

    // Set appropriate headers for image response
    res.set({
      'Content-Type': response.headers['content-type'] || 'image/png',
      'Cache-Control': 'public, max-age=3600', // Cache for 1 hour
      'Access-Control-Allow-Origin': req.headers.origin || '*',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });

    res.send(imageBuffer);
  } catch (error) {
    console.error('Error proxying static map:', error);
    res.status(500).json({ 
      message: 'Failed to fetch static map image',
      error: error.message 
    });
  }
});

// Get single shift
router.get('/:id', auth, async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id)
      .populate({
        path: 'job',
        select: 'jobID name projectId status asbestosRemovalist description projectName client',
        populate: {
          path: 'projectId',
          select: 'projectID name'
        }
      })
      .populate('supervisor', 'firstName lastName');
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }
    res.json(shift);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Create a new shift
router.post('/', auth, checkPermission(['jobs.create']), async (req, res) => {
  try {
    // Validate required fields
    const requiredFields = ['job', 'jobModel', 'name', 'date', 'startTime', 'endTime', 'supervisor'];
    const missingFields = requiredFields.filter(field => !req.body[field]);
    
    if (missingFields.length > 0) {
      return res.status(400).json({ 
        message: 'Missing required fields', 
        fields: missingFields 
      });
    }
    
    const shift = new Shift(req.body);
    
    const newShift = await shift.save();

    if (
      (req.body.jobModel && req.body.jobModel === 'AsbestosRemovalJob') ||
      (!req.body.jobModel && newShift.jobModel === 'AsbestosRemovalJob')
    ) {
      await syncAirMonitoringForJob(newShift.job);
    }
    // LeadRemovalJob shifts are not synced to job flags (lead has its own flow)
    
    res.status(201).json(newShift);
  } catch (error) {
    console.error('Error creating shift:', error);
    console.error('Error details:', {
      message: error.message,
      name: error.name,
      errors: error.errors
    });
    res.status(400).json({ 
      message: error.message,
      details: error.errors || {}
    });
  }
});

// Update a shift
router.patch('/:id', auth, checkPermission(['jobs.edit', 'jobs.authorize_reports']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id);
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    const shiftBeforeUpdate = shift.toObject();

    // Only update the fields that are provided in the request
    const allowedUpdates = [
      'status',
      'reportApprovedBy',
      'reportIssueDate',
      'reportViewedAt',
      'analysedBy',
      'analysisDate',
      'samplesReceivedDate',
      'submittedBy',
      'descriptionOfWorks',
      'analysisTurnaroundDate',
      'analysisTurnaroundType',
      'notes',
      'defaultSampler',
      'revision',
      'sitePlan',
      'sitePlanData',
      'analysisReportPath',
      'analysisReportOriginalName',
      'date',
      'asbestosRemovalist'
    ];

    // Filter out any fields that aren't in allowedUpdates
    const updates = Object.keys(req.body)
      .filter(key => allowedUpdates.includes(key))
      .reduce((obj, key) => {
        obj[key] = req.body[key];
        return obj;
      }, {});

    // Date edits from the shift dialog send YYYY-MM-DD. Ignore other shapes so a
    // full-object patch (for example authorisation) does not rewrite the stored date.
    if (
      updates.date !== undefined &&
      !(typeof updates.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(updates.date))
    ) {
      delete updates.date;
    }

    if (updates.asbestosRemovalist !== undefined) {
      updates.asbestosRemovalist =
        typeof updates.asbestosRemovalist === 'string'
          ? updates.asbestosRemovalist.trim()
          : '';
    }

    // Preserve the first authorisation date for filename continuity across revisions.
    if (
      updates.reportIssueDate !== undefined &&
      shift.reportIssueDate
    ) {
      delete updates.reportIssueDate;
    }

    const becomingAuthorised =
      updates.reportApprovedBy !== undefined &&
      updates.reportApprovedBy &&
      !shiftBeforeUpdate.reportApprovedBy;

    if (
      becomingAuthorised &&
      shift.jobModel === 'LeadRemovalJob' &&
      req.user?.reportProofer !== true
    ) {
      return res.status(403).json({
        message: 'Only report proofers can authorise lead air monitoring reports',
      });
    }

    // Update each field individually
    for (const [key, value] of Object.entries(updates)) {
      shift[key] = value;
    }

    // Freeze report reference on first authorisation.
    if (becomingAuthorised && !shift.reportReference) {
      try {
        await freezeShiftReportReference(shift);
      } catch (refErr) {
        console.error('Failed to freeze shift report reference:', refErr);
      }
    }
    
    // Ensure descriptionOfWorks is set (for existing shifts that might not have it)
    if (!shift.descriptionOfWorks) {
      shift.descriptionOfWorks = "";
    }
    
    // Ensure jobModel is set (for existing shifts that might not have it)
    if (!shift.jobModel) {
      shift.jobModel = "AsbestosRemovalJob";
    }
    
    try {
      // Validate the document before saving
      const validationError = shift.validateSync();
      if (validationError) {
        return res.status(400).json({ 
          message: 'Validation error updating shift',
          details: validationError.message,
          errors: validationError.errors
        });
      }

      const updatedShift = await shift.save();

      await notifyShiftAuthorisationRequesterOnApproval(
        shiftBeforeUpdate,
        updatedShift,
      );

      if (shift.job && shift.jobModel === 'AsbestosRemovalJob') {
        await syncAirMonitoringForJob(shift.job);
      }

      const approvalCleared =
        hasNonEmptyApproval(shiftBeforeUpdate.reportApprovedBy) &&
        !hasNonEmptyApproval(updatedShift.reportApprovedBy);
      if (approvalCleared) {
        try {
          const populatedShift = await Shift.findById(updatedShift._id)
            .populate({
              path: 'job',
              populate: { path: 'projectId', select: '_id' },
            });
          const projectId =
            populatedShift?.job?.projectId?._id || populatedShift?.job?.projectId;
          await invalidateProjectReportCategories(projectId);
        } catch (err) {
          console.error('Error invalidating report categories after shift approval cleared:', err);
        }
      }

      // Update project's reports_present field if shift is completed
      if (
        updatedShift.status === 'analysis_complete' ||
        updatedShift.status === 'shift_complete' ||
        updatedShift.status === 'complete' ||
        updatedShift.reportApprovedBy
      ) {
        try {
          const populatedShift = await Shift.findById(updatedShift._id)
            .populate({
              path: 'job',
              populate: {
                path: 'projectId',
                select: '_id'
              }
            });
          if (populatedShift.job && populatedShift.job.projectId) {
            const projectId = populatedShift.job.projectId._id || populatedShift.job.projectId;
            await Project.findByIdAndUpdate(projectId, { reports_present: true });
            const {
              addReportCategories,
              REPORT_CATEGORIES,
            } = require('../services/projectReportCategoriesService');
            const category =
              populatedShift.jobModel === 'LeadRemovalJob' ||
              updatedShift.jobModel === 'LeadRemovalJob'
                ? REPORT_CATEGORIES.LEAD_REMOVAL
                : REPORT_CATEGORIES.ASBESTOS_REMOVAL;
            await addReportCategories(projectId, category);
          }
        } catch (error) {
          console.error("Error updating project reports_present field:", error);
        }
      }
      res.json(updatedShift);
    } catch (saveError) {
      return res.status(400).json({ 
        message: 'Error saving shift',
        details: saveError.message,
        errors: saveError.errors
      });
    }
  } catch (error) {
    res.status(400).json({ 
      message: error.message,
      details: error.stack
    });
  }
});

// Update a shift (PUT)
router.put('/:id', auth, checkPermission(['jobs.edit', 'jobs.authorize_reports']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id);
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    const previousJobId = shift.job ? shift.job.toString() : null;
    const previousJobModel = shift.jobModel || 'AsbestosRemovalJob';

    const shiftBeforeUpdate = shift.toObject();

    // Update all fields from the request body
    Object.assign(shift, req.body);

    try {
      // Validate before saving
      const validationError = shift.validateSync();
      if (validationError) {
        return res.status(400).json({ 
          message: 'Validation error updating shift',
          details: validationError.message,
          errors: validationError.errors
        });
      }

      const updatedShift = await shift.save();

      await notifyShiftAuthorisationRequesterOnApproval(
        shiftBeforeUpdate,
        updatedShift,
      );


      const updatedJobId = updatedShift.job ? updatedShift.job.toString() : null;

      if (updatedJobId && updatedShift.jobModel === 'AsbestosRemovalJob') {
        await syncAirMonitoringForJob(updatedJobId);
      }

      if (
        previousJobId &&
        updatedJobId &&
        previousJobId !== updatedJobId &&
        previousJobModel === 'AsbestosRemovalJob'
      ) {
        await syncAirMonitoringForJob(previousJobId);
      }
      
      
      res.json(updatedShift);
    } catch (saveError) {
      return res.status(400).json({ 
        message: 'Error saving shift',
        details: saveError.message,
        errors: saveError.errors
      });
    }
  } catch (error) {
    res.status(400).json({ 
      message: error.message,
      details: error.stack
    });
  }
});

// Reopen a shift for editing (admin only)
router.patch('/:id/reopen', auth, checkPermission(['admin.update']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id);
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    // Check if shift is in a state that can be reopened
    if (
      ![
        'analysis_complete',
        'shift_complete',
        'complete',
        'samples_submitted_to_lab',
      ].includes(shift.status)
    ) {
      return res.status(400).json({
        message: `Cannot reopen shift with status: ${shift.status}`
      });
    }

    // Reopen by resetting status to "in progress" (ongoing) so the shift can be edited again.
    // Preserve first reportIssueDate / reportReference for stable filenames across revisions.
    shift.status = 'ongoing';
    if (hasNonEmptyApproval(shift.reportApprovedBy)) {
      shift.revision = (typeof shift.revision === 'number' ? shift.revision : 0) + 1;
    }
    shift.reportApprovedBy = undefined;
    shift.markModified('reportApprovedBy');
    shift.reportViewedAt = null;

    const updatedShift = await shift.save();
    await Shift.updateOne(
      { _id: shift._id },
      { $unset: { reportApprovedBy: 1 } },
    );
    if (shift.job && (shift.jobModel === 'AsbestosRemovalJob' || !shift.jobModel)) {
      await syncAirMonitoringForJob(shift.job);
    }
    try {
      const populatedShift = await Shift.findById(shift._id)
        .populate({
          path: 'job',
          populate: { path: 'projectId', select: '_id' },
        });
      const projectId =
        populatedShift?.job?.projectId?._id || populatedShift?.job?.projectId;
      await invalidateProjectReportCategories(projectId);
    } catch (err) {
      console.error('Error invalidating report categories after shift reopen:', err);
    }
    res.json({
      message: 'Shift reopened successfully',
      shift: updatedShift
    });
  } catch (error) {
    console.error('Error reopening shift:', error);
    res.status(500).json({ message: error.message });
  }
});

// POST /api/air-monitoring-shifts/:id/revise-report — from Project Reports
router.post('/:id/revise-report', auth, checkPermission(['jobs.edit', 'jobs.authorize_reports']), async (req, res) => {
  let archive = null;
  let saved = false;
  try {
    const shift = await Shift.findById(req.params.id);
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    const reportable =
      ['analysis_complete', 'shift_complete', 'complete'].includes(shift.status) ||
      hasNonEmptyApproval(shift.reportApprovedBy);
    if (!reportable) {
      return res.status(400).json({
        message: 'This shift report cannot be revised from Project Reports until it is complete or authorised.',
        unchanged: true,
      });
    }

    const request = readRevisionRequest(req);
    const isLead = shift.jobModel === 'LeadRemovalJob';
    const reportType = isLead ? 'lead_shift' : 'shift';
    const currentRevision = typeof shift.revision === 'number' ? shift.revision : 0;
    let projectId = null;
    if (shift.job) {
      const JobModel = isLead ? LeadRemovalJob : AsbestosRemovalJob;
      const parent = await JobModel.findById(shift.job).select('projectId').lean();
      projectId = parent?.projectId || null;
    }

    if (!request.informal) {
      archive = await archiveSupersededPdf({
        reportType,
        reportId: shift._id,
        reportKey: reportType,
        projectId,
        currentRevision,
        reason: request.reason,
        revisedBy: req.user._id || req.user.id,
        pdfBuffer: request.pdfBuffer,
        filename: request.filename,
        issuedAt: shift.reportIssueDate,
        approvedBy: shift.reportApprovedBy,
      });
    }

    shift.status = 'ongoing';
    if (!request.informal) {
      shift.revision = currentRevision + 1;
    }
    shift.reportApprovedBy = undefined;
    shift.markModified('reportApprovedBy');
    shift.reportViewedAt = null;
    // A new revision is a draft until it is authorised again.
    shift.reportIssueDate = undefined;
    shift.reportReference = undefined;
    shift.markModified('reportIssueDate');
    shift.markModified('reportReference');
    if (shift.deletedAt) {
      shift.deletedAt = null;
    }
    await shift.save();
    saved = true;
    await Shift.updateOne(
      { _id: shift._id },
      { $unset: { reportApprovedBy: 1, reportIssueDate: 1, reportReference: 1 } },
    );

    if (shift.job && (shift.jobModel === 'AsbestosRemovalJob' || !shift.jobModel)) {
      await syncAirMonitoringForJob(shift.job);
    }

    const job = await reopenRemovalJob({
      jobId: shift.job?._id || shift.job,
      jobModel: isLead ? 'LeadRemovalJob' : 'AsbestosRemovalJob',
    });

    await invalidateProjectReportCategories(job?.projectId || projectId);

    const label = isLead ? 'Lead monitoring' : 'Air monitoring';
    const notificationWarning = request.informal
      ? null
      : await notifyEmployeeRevision({
          user: req.user,
          projectId: job?.projectId || projectId,
          reportLabel: REPORT_LABELS[reportType],
          revisionNumber: currentRevision + 1,
          reason: request.reason,
        });
    res.json({
      message: request.informal
        ? `${label} report reopened for editing without a new revision. Re-authorise when ready.`
        : `${label} report reopened for editing. The job is back in progress — re-authorise when ready.`,
      notificationWarning,
      shift,
      job,
    });
  } catch (error) {
    if (!saved) await rollbackArchive(archive);
    if (error.status || error.code) return sendRevisionError(res, error);
    console.error('Error revising shift report:', error);
    return sendRevisionError(res, error);
  }
});

// Soft-delete a shift (restorable from archived data page)
router.delete('/:id', auth, checkPermission(['jobs.delete']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id);
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }
    if (shift.deletedAt) {
      return res.status(400).json({ message: 'Shift is already archived' });
    }
    shift.deletedAt = new Date();
    await shift.save();
    if (
      shift.job &&
      (shift.jobModel === 'AsbestosRemovalJob' || !shift.jobModel)
    ) {
      await syncAirMonitoringForJob(shift.job);
    }
    res.json({ message: 'Shift archived' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Restore a soft-deleted shift
router.patch('/:id/restore', auth, checkPermission(['jobs.edit']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id);
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }
    if (!shift.deletedAt) {
      return res.status(400).json({ message: 'Shift is not archived' });
    }
    shift.deletedAt = null;
    await shift.save();
    if (
      shift.job &&
      (shift.jobModel === 'AsbestosRemovalJob' || !shift.jobModel)
    ) {
      await syncAirMonitoringForJob(shift.job);
    }
    const populated = await Shift.findById(shift._id)
      .populate('job')
      .populate('samples');
    res.json(populated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Save site plan data for a shift
router.patch('/:id/site-plan', auth, checkPermission(['jobs.edit']), async (req, res) => {
  try {
    const { sitePlan, sitePlanData } = req.body;
    
    const shift = await Shift.findById(req.params.id);
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    // Update site plan fields
    shift.sitePlan = sitePlan;
    if (sitePlanData) {
      shift.sitePlanData = sitePlanData;
    } else if (!sitePlan) {
      // If sitePlan is false, clear the sitePlanData
      shift.sitePlanData = undefined;
    }

    await shift.save();
    res.json(shift);
  } catch (error) {
    console.error('Error saving site plan:', error);
    res.status(500).json({ message: error.message });
  }
});

// Get site plan data for a shift
router.get('/:id/site-plan', auth, checkPermission(['jobs.view']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id)
      .select('sitePlan sitePlanData');
    
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    res.json({
      sitePlan: shift.sitePlan,
      sitePlanData: shift.sitePlanData
    });
  } catch (error) {
    console.error('Error fetching site plan:', error);
    res.status(500).json({ message: error.message });
  }
});

// Upload lead analysis report PDF(s) for a shift (replaces all reports; backwards compatible single-file upload)
router.post('/:id/upload-analysis-report', auth, checkPermission(['jobs.edit']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id).select(
      '+analysisReportData +analysisReports.data',
    );
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    const uploaded =
      normalizeUploadedFiles(req.files?.files) ||
      [];
    const single = req.files?.file;
    const files = uploaded.length > 0 ? uploaded : normalizeUploadedFiles(single);

    if (!files.length) {
      return res.status(400).json({ error: 'No file uploaded' });
    }
    if (files.length > MAX_ANALYSIS_REPORT_FILES) {
      return res.status(400).json({
        error: `Too many files. Maximum is ${MAX_ANALYSIS_REPORT_FILES} analysis reports per shift.`,
      });
    }

    let totalRaw = 0;
    const reports = [];
    for (const file of files) {
      const validationError = validatePdfUpload(file);
      if (validationError) {
        return res.status(400).json({ error: validationError });
      }
      totalRaw += file.size;
      if (totalRaw > MAX_ANALYSIS_REPORTS_TOTAL_RAW_BYTES) {
        return res.status(400).json({
          error: 'Total size of analysis reports exceeds the storage limit for this shift.',
        });
      }
      const rawBuffer = bufferFromUpload(file);
      reports.push({
        originalName: file.name,
        data: rawBuffer.toString('base64'),
      });
    }

    shift.analysisReports = reports;
    syncLegacyAnalysisReportFields(shift, reports);
    await shift.save();

    res.json({
      message: 'Analysis report uploaded successfully',
      analysisReportOriginalName: shift.analysisReportOriginalName,
      analysisReportFiles: reports.map((r, index) => ({
        id: shift.analysisReports[index]._id,
        originalName: r.originalName,
      })),
    });
  } catch (error) {
    console.error('Error uploading analysis report:', error);
    res.status(500).json({ message: error.message });
  }
});

// Replace lead analysis reports using an ordered manifest (existing + new uploads)
router.put('/:id/analysis-reports', auth, checkPermission(['jobs.edit']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id).select(
      '+analysisReportData +analysisReports.data',
    );
    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    let manifest = [];
    try {
      manifest = JSON.parse(req.body?.manifest || '[]');
    } catch {
      return res.status(400).json({ error: 'Invalid manifest JSON' });
    }

    if (!Array.isArray(manifest)) {
      return res.status(400).json({ error: 'Manifest must be an array' });
    }

    if (manifest.length > MAX_ANALYSIS_REPORT_FILES) {
      return res.status(400).json({
        error: `Too many files. Maximum is ${MAX_ANALYSIS_REPORT_FILES} analysis reports per shift.`,
      });
    }

    const existingEntries = getShiftAnalysisReportEntries(shift);
    const existingById = new Map(
      existingEntries.map((entry) => [String(entry._id), entry]),
    );

    const reports = [];
    let totalRaw = 0;

    for (const item of manifest) {
      if (item?.kind === 'existing') {
        const existing = existingById.get(String(item.id));
        if (!existing?.data) {
          return res.status(400).json({ error: 'Referenced analysis report no longer exists' });
        }
        const buf = Buffer.from(existing.data, 'base64');
        totalRaw += buf.length;
        if (totalRaw > MAX_ANALYSIS_REPORTS_TOTAL_RAW_BYTES) {
          return res.status(400).json({
            error: 'Total size of analysis reports exceeds the storage limit for this shift.',
          });
        }
        reports.push({
          originalName: existing.originalName,
          data: existing.data,
        });
      } else if (item?.kind === 'new') {
        const fileKey = item.fileKey;
        if (!fileKey || !req.files?.[fileKey]) {
          return res.status(400).json({ error: `Missing uploaded file for key ${fileKey}` });
        }
        const file = req.files[fileKey];
        const validationError = validatePdfUpload(file);
        if (validationError) {
          return res.status(400).json({ error: validationError });
        }
        totalRaw += file.size;
        if (totalRaw > MAX_ANALYSIS_REPORTS_TOTAL_RAW_BYTES) {
          return res.status(400).json({
            error: 'Total size of analysis reports exceeds the storage limit for this shift.',
          });
        }
        const rawBuffer = bufferFromUpload(file);
        reports.push({
          originalName: file.name,
          data: rawBuffer.toString('base64'),
        });
      } else {
        return res.status(400).json({ error: 'Invalid manifest entry' });
      }
    }

    shift.analysisReports = reports;
    syncLegacyAnalysisReportFields(shift, reports);
    await shift.save();

    res.json({
      message: reports.length
        ? 'Analysis reports saved successfully'
        : 'Analysis reports cleared',
      analysisReportFiles: (shift.analysisReports || []).map((r) => ({
        id: r._id,
        originalName: r.originalName,
      })),
    });
  } catch (error) {
    console.error('Error saving analysis reports:', error);
    res.status(500).json({ message: error.message });
  }
});

// Download lead analysis report PDF for a shift (merged, in display order)
router.get('/:id/analysis-report', auth, checkPermission(['jobs.view']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id).select(
      '+analysisReportData +analysisReports.data analysisReportOriginalName analysisReportPath',
    );
    if (!shift) {
      console.warn('[analysis-report] Shift not found:', req.params.id);
      return res.status(404).json({ message: 'Analysis report not found' });
    }

    const entries = getShiftAnalysisReportEntries(shift);
    if (!entries.length) {
      console.warn('[analysis-report] No analysisReportData for shift:', req.params.id);
      return res.status(404).json({ message: 'Analysis report not found' });
    }

    const pdfBuffers = entries
      .map((entry) => {
        const pdfBuffer = Buffer.from(entry.data, 'base64');
        return pdfBuffer?.length ? pdfBuffer : null;
      })
      .filter(Boolean);

    if (!pdfBuffers.length) {
      return res.status(404).json({ message: 'Analysis report not found' });
    }

    const mergedBuffer = await mergePdfBuffers(pdfBuffers);
    const name =
      entries.length === 1
        ? entries[0].originalName || 'analysis-report.pdf'
        : 'analysis-reports.pdf';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      buildContentDispositionAttachment(name, { defaultFilename: 'analysis-report.pdf' }),
    );
    res.send(mergedBuffer);
  } catch (error) {
    console.error('Error downloading analysis report:', error);
    res.status(500).json({ message: error.message });
  }
});

// Generate Chain of Custody PDF for a shift
router.get('/:id/chain-of-custody', auth, checkPermission(['jobs.view']), async (req, res) => {
  try {
    const shift = await Shift.findById(req.params.id)
      .populate({
        path: 'job',
        select: 'jobID name projectId status asbestosRemovalist description projectName client',
        populate: {
          path: 'projectId',
          select: 'projectID name client',
          populate: {
            path: 'client',
            select: 'name contact1Name contact1Email address'
          }
        }
      });

    if (!shift) {
      return res.status(404).json({ message: 'Shift not found' });
    }

    // Get samples directly from Sample collection
    const samples = await Sample.find({ shift: req.params.id })
      .select('sampleNumber cowlNo fullSampleID')
      .sort({ fullSampleID: 1 });
    
    // Generate a simple HTML-based COC document
    const fs = require('fs');
    const path = require('path');
    
    // Load logo
    const logoPath = path.join(__dirname, '../assets/logo.png');
    let logoBase64 = '';
    try {
      logoBase64 = fs.readFileSync(logoPath).toString('base64');
    } catch (error) {
      console.warn('Could not load logo:', error.message);
    }

    // Get project and client info
    const project = shift.job?.projectId;
    const client = project?.client;
    const projectName = project?.name || 'Unknown Project';
    const projectID = project?.projectID || 'LDJxxxx';
    const clientName = client?.name || 'Unknown Client';

    // Format shift date
    const shiftDate = shift.date ? formatDateSydney(shift.date) : 'N/A';
    
    // Get submission info
    let submittedBy = shift.submittedBy;
    if (!submittedBy && req.user) {
      // Fallback to current user if submittedBy is not set
      submittedBy = `${req.user.firstName} ${req.user.lastName}`;
    }
    if (!submittedBy) {
      submittedBy = 'Not provided';
    }
    
    const submissionDate = shift.samplesReceivedDate 
      ? formatDateSydney(shift.samplesReceivedDate) 
      : shiftDate;
    
    // Create simple HTML document
    const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Chain of Custody - ${projectID}</title>
  <style>
    body {
      font-family: Arial, sans-serif;
      margin: 0;
      padding: 20px;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 30px;
    }
    .logo {
      max-width: 200px;
      max-height: 80px;
    }
    .company-info {
      text-align: right;
      font-size: 12px;
    }
    h1 {
      text-align: center;
      color: #333;
      border-bottom: 3px solid #16b12b;
      padding-bottom: 10px;
      margin-bottom: 30px;
    }
    .info-section {
      margin-bottom: 30px;
    }
    .info-row {
      display: flex;
      margin-bottom: 10px;
    }
    .info-label {
      font-weight: bold;
      width: 200px;
    }
    .info-value {
      flex: 1;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 20px;
    }
    th, td {
      border: 1px solid #ddd;
      padding: 12px;
      text-align: left;
    }
    th {
      background-color: #16b12b;
      color: white;
    }
    .signature-section {
      margin-top: 50px;
    }
    .signature-row {
      display: flex;
      justify-content: flex-start;
      margin-top: 30px;
    }
    .signature-box {
      width: 300px;
      border-top: 1px solid #333;
      padding-top: 10px;
    }
  </style>
</head>
<body>
  <div class="header">
    <img class="logo" src="data:image/png;base64,${logoBase64}" alt="Logo" />
    <div class="company-info">
      Lancaster & Dickenson Consulting Pty Ltd<br />
      4/6 Dacre Street, Mitchell ACT 2911<br />
      enquiries@landd.com.au<br />
      (02) 6241 2779
    </div>
  </div>

  <h1>CHAIN OF CUSTODY</h1>

  <div class="info-section">
    <div class="info-row">
      <div class="info-label">Client:</div>
      <div class="info-value">${clientName}</div>
    </div>
    <div class="info-row">
      <div class="info-label">Project:</div>
      <div class="info-value">${projectName}</div>
    </div>
    <div class="info-row">
      <div class="info-label">L&D Reference:</div>
      <div class="info-value">${projectID}</div>
    </div>
    <div class="info-row">
      <div class="info-label">Shift Date:</div>
      <div class="info-value">${shiftDate}</div>
    </div>
    <div class="info-row">
      <div class="info-label">Number of Samples:</div>
      <div class="info-value">${samples.length}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Sample Number</th>
        <th>Cowl Number</th>
      </tr>
    </thead>
    <tbody>
      ${samples.map((sample) => `
        <tr>
          <td>${sample.fullSampleID || sample.sampleNumber || 'N/A'}</td>
          <td>${sample.cowlNo || 'N/A'}</td>
        </tr>
      `).join('')}
      ${samples.length < 10 ? Array(10 - samples.length).fill('<tr><td></td><td></td></tr>').join('') : ''}
    </tbody>
  </table>

  <div class="signature-section">
    <div class="signature-row">
      <div class="signature-box">
        <strong>Submitted By:</strong><br />${submittedBy}<br /><br />
        <strong>Date:</strong><br />${submissionDate}
      </div>
    </div>
  </div>
</body>
</html>
    `;

    // Use puppeteer to generate PDF
    const puppeteer = require('puppeteer');
    const browser = await puppeteer.launch();
    const page = await browser.newPage();
    await page.setContent(htmlContent, { waitUntil: 'networkidle0' });
    
    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: {
        top: '0.5in',
        right: '0.5in',
        bottom: '0.5in',
        left: '0.5in'
      }
    });

    await browser.close();

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      buildContentDispositionAttachment(
        buildLDChainOfCustodyFilename({ projectId: projectID })
      )
    );
    res.send(pdfBuffer);
  } catch (error) {
    console.error('Error generating Chain of Custody PDF:', error);
    res.status(500).json({ message: error.message });
  }
});

router.post(
  '/:id/send-for-authorisation',
  auth,
  checkPermission(['jobs.edit']),
  async (req, res) => {
    try {
      const shift = await Shift.findById(req.params.id)
        .populate({
          path: 'job',
          populate: {
            path: 'projectId',
            select: 'projectID name client',
            populate: {
              path: 'client',
              select: 'name',
            },
          },
        });

      if (!shift) {
        return res.status(404).json({ message: 'Shift not found' });
      }

      if (!['analysis_complete', 'shift_complete', 'complete'].includes(shift.status)) {
        return res.status(400).json({
          message:
            'Shift must have analysis completed before sending for authorisation',
        });
      }

      if (shift.reportApprovedBy) {
        return res
          .status(400)
          .json({ message: 'Report has already been authorised' });
      }

      // Asbestos air monitoring is authorised by lab signatories.
      // Lead air monitoring is authorised by report proofers.
      const isLeadJob = shift.jobModel === 'LeadRemovalJob';
      const approverRoleLabel = isLeadJob ? 'report proofer' : 'lab signatory';
      const approverUsers = await User.find({
        ...(isLeadJob ? { reportProofer: true } : { labSignatory: true }),
        isActive: true,
      }).select('firstName lastName email');

      if (approverUsers.length === 0) {
        return res
          .status(400)
          .json({ message: `No ${approverRoleLabel} users found` });
      }

      let projectName =
        shift.job?.projectId?.name ||
        shift.job?.projectName ||
        'Unknown Project';
      let projectID =
        shift.job?.projectId?.projectID || shift.job?.jobID || 'N/A';
      let clientName =
        shift.job?.projectId?.client?.name ||
        shift.job?.client ||
        'the client';

      if (
        shift.job?.projectId &&
        typeof shift.job.projectId === 'string'
      ) {
        const projectDoc = await Project.findById(
          shift.job.projectId
        ).populate('client', 'name');
        if (projectDoc) {
          projectName = projectDoc.name || projectName;
          projectID = projectDoc.projectID || projectID;
          clientName = projectDoc.client?.name || clientName;
        }
      } else if (
        shift.job?.projectId &&
        shift.job.projectId?.client &&
        typeof shift.job.projectId.client === 'string'
      ) {
        const clientDoc = await Client.findById(
          shift.job.projectId.client
        ).select('name');
        if (clientDoc) {
          clientName = clientDoc.name || clientName;
        }
      }

      const requesterName =
        req.user?.firstName && req.user?.lastName
          ? `${req.user.firstName} ${req.user.lastName}`
          : req.user?.email || 'A user';

      // Store who requested authorisation
      shift.authorisationRequestedBy = req.user._id;
      shift.authorisationRequestedByEmail = req.user.email;
      await shift.save();

      const shiftName = shift.name || 'Air Monitoring Shift';
      const shiftDate = shift.date
        ? formatDateSydney(shift.date)
        : 'N/A';

      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      const jobId =
        typeof shift.job?.id === 'string'
          ? shift.job.id
          : shift.job?._id?.toString() || shift.job?.toString();
      const monitoringType = isLeadJob ? 'Lead' : 'Asbestos';
      const reportTypeArticle = isLeadJob ? 'A' : 'An';
      const jobUrl = jobId
        ? `${frontendUrl}/${isLeadJob ? 'lead-removal' : 'asbestos-removal'}/jobs/${jobId}/details`
        : `${frontendUrl}/projects`;

      // Respond immediately so the UI is not blocked; send emails in the background
      const emailPayload = {
        sendMail,
        approverUsers,
        projectID,
        projectName,
        clientName,
        shiftName,
        shiftDate,
        requesterName,
        jobUrl,
        monitoringType,
        reportTypeArticle,
      };
      setImmediate(() => {
        Promise.all(
          emailPayload.approverUsers.map(async (user) => {
            await emailPayload.sendMail({
              to: user.email,
              subject: `${emailPayload.monitoringType} Air Monitoring - Report Authorisation Required - ${emailPayload.projectID}`,
              text: `
${emailPayload.reportTypeArticle} ${emailPayload.monitoringType.toLowerCase()} air monitoring shift report is ready for authorisation.

Monitoring: ${emailPayload.monitoringType}

Project: ${emailPayload.projectName} (${emailPayload.projectID})
Client: ${emailPayload.clientName}
Shift: ${emailPayload.shiftName}
Shift Date: ${emailPayload.shiftDate}
Requested by: ${emailPayload.requesterName}

Review the report at: ${emailPayload.jobUrl}
              `.trim(),
              html: `
              <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
                <div style="margin-bottom: 30px;">
                  <h1 style="color: rgb(25, 138, 44); font-size: 24px; margin: 0; padding: 0;">L&D Consulting App</h1>
                </div>
                <div style="color: #333; line-height: 1.6;">
                  <h2 style="color: rgb(25, 138, 44); margin-bottom: 8px;">Report Authorisation Required</h2>
                  <p style="font-size: 18px; font-weight: bold; color: #111; margin: 0 0 20px;">${emailPayload.monitoringType} air monitoring</p>
                  <p>Hello ${user.firstName},</p>
                  <p>${emailPayload.reportTypeArticle} ${emailPayload.monitoringType.toLowerCase()} air monitoring shift report is ready for your authorisation:</p>
                  <div style="background-color: #f5f5f5; padding: 15px; border-radius: 4px; margin: 20px 0;">
                    <p style="margin: 5px 0;"><strong>Monitoring:</strong> ${emailPayload.monitoringType}</p>
                    <p style="margin: 5px 0;"><strong>Project:</strong> ${emailPayload.projectName}</p>
                    <p style="margin: 5px 0;"><strong>Project ID:</strong> ${emailPayload.projectID}</p>
                    <p style="margin: 5px 0;"><strong>Client:</strong> ${emailPayload.clientName}</p>
                    <p style="margin: 5px 0;"><strong>Shift:</strong> ${emailPayload.shiftName}</p>
                    <p style="margin: 5px 0;"><strong>Shift Date:</strong> ${emailPayload.shiftDate}</p>
                    <p style="margin: 5px 0;"><strong>Requested by:</strong> ${emailPayload.requesterName}</p>
                  </div>
                  <div style="text-align: center; margin: 30px 0;">
                    <a href="${emailPayload.jobUrl}" style="background-color: rgb(25, 138, 44); color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Review Report</a>
                  </div>
                  <p>Please review and authorise the report at your earliest convenience.</p>
                  <hr style="border: none; border-top: 1px solid #e0e0e0; margin: 30px 0;">
                  <p style="color: #666; font-size: 12px;">This is an automated message, please do not reply to this email.</p>
                </div>
              </div>
            `,
            });
          })
        ).catch((err) => {
          console.error('Background send authorisation emails (shift) failed:', err);
        });
      });

      return res.json({
        message: `Authorisation request emails are being sent to ${approverUsers.length} ${approverRoleLabel} user(s)`,
        recipients: approverUsers.map((user) => ({
          email: user.email,
          name: `${user.firstName} ${user.lastName}`,
        })),
      });
    } catch (error) {
      console.error('Error sending authorisation request emails:', error);
      return res.status(500).json({
        message: 'Failed to send authorisation request emails',
        error: error.message,
      });
    }
  }
);

module.exports = router;