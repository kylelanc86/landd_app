const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const auth = require('../middleware/auth');
const checkPermission = require('../middleware/checkPermission');
const Project = require('../models/Project');
const AsbestosRemovalJob = require('../models/AsbestosRemovalJob');
const Shift = require('../models/Shift');
const Sample = require('../models/Sample');
const Invoice = require('../models/Invoice');
const AsbestosAssessment = require('../models/assessmentTemplates/asbestos/AsbestosAssessment');
const { alignReusedRevisionIssueDate } = require('../services/reportRevisionService');

const notDeletedAssessmentFilter = {
  $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
};
const notDeletedShiftFilter = {
  $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
};
const notDeletedClearanceFilter = {
  $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
};

function hasClientSuppliedReportApproval(doc) {
  const v = doc.reportApprovedBy;
  return v != null && String(v).trim() !== '';
}

/** Completed client/L&D supplied jobs: explicit Completed status or lab sign-off recorded. */
const completedClientSuppliedJobFilter = {
  $or: [
    { status: 'Completed' },
    { reportApprovedBy: { $exists: true, $nin: [null, ''] } },
  ],
};

function mapClientSuppliedJobToReport(job, reportType, defaultDescription) {
  const isLdSupplied = job.supplyType === 'ld';
  const isStandaloneLd =
    isLdSupplied &&
    (job.linkedAssessmentId == null || job.linkedAssessmentId === undefined);

  let description = defaultDescription;
  if (isStandaloneLd) {
    const label = defaultDescription.replace(/ Report$/, '');
    description = job.jobNumber
      ? `L&D Supplied ${label} (${job.jobNumber})`
      : `L&D Supplied ${label}`;
  } else if (job.jobNumber) {
    description = `${defaultDescription} (${job.jobNumber})`;
  }

  return {
    id: job._id,
    date: job.reportIssueDate || job.analysisDate || job.updatedAt,
    type: reportType,
    reference: job.projectId?.projectID || job._id.toString(),
    description,
    status: job.status,
    analyst: job.analyst || 'Unknown',
    sampleCount: job.sampleCount,
    revision: job.revision || 0,
    chainOfCustody: job.chainOfCustody || null,
    supplyType: job.supplyType || 'client',
    jobNumber: job.jobNumber || null,
    reportApprovedBy: job.reportApprovedBy || null,
    reportIssueDate: job.reportIssueDate || null,
  };
}

/**
 * Lightweight: which report categories exist for a project.
 * Uses Project.reportCategories cache when present; otherwise computes once and stores it.
 */
router.get(
  '/project/:projectId/categories',
  auth,
  checkPermission(['projects.view']),
  async (req, res) => {
    try {
      const { projectId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(projectId)) {
        return res.status(400).json({ message: 'Invalid project ID' });
      }

      const {
        getReportCategories,
      } = require('../services/projectReportCategoriesService');

      const categories = await getReportCategories(projectId);
      res.json({ categories });
    } catch (error) {
      console.error('Error fetching report categories:', error);
      const status = error.message === 'Project not found' ? 404 : 500;
      res.status(status).json({ message: error.message });
    }
  }
);

// Get Asbestos Assessment Reports (final-authorised jobs only)
router.get('/asbestos-assessment/:projectId', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const assessments = await AsbestosAssessment.find({
      projectId: req.params.projectId,
      jobType: { $in: ['asbestos-assessment', 'residential-asbestos', null] },
      reportAuthorisedBy: { $exists: true, $nin: [null, ''] },
      ...notDeletedAssessmentFilter,
    })
      .select(
        'assessmentDate createdAt description status jobType reportAuthorisedBy revision assessorId projectId',
      )
      .populate('projectId', 'projectID')
      .populate('assessorId', 'firstName lastName')
      .lean();

    const reports = assessments.map((assessment) => ({
      id: assessment._id,
      date: assessment.assessmentDate || assessment.createdAt,
      type: 'asbestos_assessment',
      reference: assessment.projectId?.projectID || 'Unknown',
      description:
        assessment.jobType === 'residential-asbestos'
          ? assessment.description || 'Residential Asbestos Assessment Report'
          : assessment.description || 'Asbestos Assessment Report',
      status: assessment.status,
      jobType: assessment.jobType || 'asbestos-assessment',
      reportAuthorisedBy: assessment.reportAuthorisedBy || null,
      revision: assessment.revision || 0,
      assessorName: assessment.assessorId
        ? `${assessment.assessorId.firstName} ${assessment.assessorId.lastName}`
        : 'Unknown',
    }));

    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get Air Monitoring Reports (from asbestos removal jobs)
router.get('/air-monitoring/:projectId', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const jobs = await AsbestosRemovalJob.find({ projectId: req.params.projectId })
      .populate('projectId', 'projectID name');

    const reports = [];
    for (const job of jobs) {
      const shifts = await Shift.find({
        job: job._id,
        $or: [
          { jobModel: 'AsbestosRemovalJob' },
          { jobModel: { $exists: false } },
          { jobModel: null },
        ],
        ...notDeletedShiftFilter,
      });
      for (const shift of shifts) {
        if (
          shift.status === 'analysis_complete' ||
          shift.status === 'shift_complete' ||
          shift.status === 'complete'
        ) {
          reports.push({
            id: shift._id,
            date: shift.date,
            type: 'air_monitoring',
            reference: job.projectId?.projectID || 'Unknown',
            description: shift.descriptionOfWorks || 'Air Monitoring Report',
            status: shift.status,
            jobName: job.projectName || 'Asbestos Removal Job',
            shiftName: shift.name
          });
        }
      }
    }

    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get Clearance Reports
router.get('/clearance/:projectId', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const AsbestosClearance = require('../models/clearanceTemplates/asbestos/AsbestosClearance');
    
    const clearances = await AsbestosClearance.find({
      projectId: req.params.projectId,
      status: { $in: ['complete', 'Site Work Complete'] },
      ...notDeletedClearanceFilter,
    })
      .populate('projectId', 'name projectID')
      .populate('createdBy', 'firstName lastName')
      .sort({ clearanceDate: -1 });

    const reports = clearances.map(clearance => {
      const isEnclosureCertificate = Boolean(clearance.isEnclosureCertificate);
      return {
        id: clearance._id,
        date: isEnclosureCertificate
          ? (clearance.enclosureInspectionDateTime || clearance.clearanceDate)
          : clearance.clearanceDate,
        type: isEnclosureCertificate ? 'enclosure_certificate' : 'clearance',
        reference: clearance.projectId?.projectID || 'Unknown',
        description: isEnclosureCertificate
          ? 'Enclosure Inspection Certificate'
          : `${clearance.clearanceType} Asbestos Clearance Report`,
        status: clearance.status,
        clearanceType: clearance.clearanceType,
        isEnclosureCertificate,
        LAA: clearance.LAA,
        asbestosRemovalist: clearance.asbestosRemovalist,
        additionalInfo: isEnclosureCertificate
          ? `Enclosure Certificate • ${clearance.LAA} • ${clearance.asbestosRemovalist}`
          : `${clearance.clearanceType} • ${clearance.LAA} • ${clearance.asbestosRemovalist}`,
        revision: clearance.revision || 0,
      };
    });

    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get Lead Clearance Reports
router.get('/lead-clearance/:projectId', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const LeadClearance = require('../models/clearanceTemplates/lead/LeadClearance');

    const clearances = await LeadClearance.find({
      projectId: req.params.projectId,
      status: { $in: ['complete', 'Site Work Complete'] },
    })
      .populate('projectId', 'name projectID')
      .populate('createdBy', 'firstName lastName')
      .sort({ clearanceDate: -1 });

    const reports = clearances.map(clearance => ({
      id: clearance._id,
      date: clearance.clearanceDate,
      type: 'lead_clearance',
      reference: clearance.projectId?.projectID || 'Unknown',
      description: 'Lead Clearance Report',
      status: clearance.status,
      consultant: clearance.consultant,
      leadAbatementContractor: clearance.leadAbatementContractor,
      additionalInfo: `${clearance.consultant} • ${clearance.leadAbatementContractor}`,
      revision: clearance.revision || 0,
    }));

    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get Fibre ID Reports
router.get('/fibre-id/:projectId', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const ClientSuppliedJob = require('../models/ClientSuppliedJob');
    
    const jobs = await ClientSuppliedJob.find({
      projectId: req.params.projectId,
      jobType: 'Fibre ID',
      ...completedClientSuppliedJobFilter,
    }).populate('projectId');

    for (const job of jobs) {
      await alignReusedRevisionIssueDate(job);
    }

    const reports = jobs
      .filter((job) => job.status === 'Completed' || hasClientSuppliedReportApproval(job))
      .map((job) => mapClientSuppliedJobToReport(job, 'fibre_id', 'Fibre ID Analysis Report'));

    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get Fibre Count Reports
router.get('/fibre-count/:projectId', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const ClientSuppliedJob = require('../models/ClientSuppliedJob');
    
    const jobs = await ClientSuppliedJob.find({
      projectId: req.params.projectId,
      jobType: 'Fibre Count',
      ...completedClientSuppliedJobFilter,
    }).populate('projectId');

    for (const job of jobs) {
      await alignReusedRevisionIssueDate(job);
    }

    const reports = jobs
      .filter((job) => job.status === 'Completed' || hasClientSuppliedReportApproval(job))
      .map((job) =>
        mapClientSuppliedJobToReport(job, 'fibre_count', 'Fibre Count Analysis Report'),
      );

    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Authorised Mycometer sample-type reports for a project
router.get('/mycometer/:projectId', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const MycometerJob = require('../models/MycometerJob');
    const jobs = await MycometerJob.find({
      projectId: req.params.projectId,
      analysisMeta: {
        $elemMatch: {
          reportApprovedBy: { $exists: true, $nin: [null, ''] },
        },
      },
    })
      .select('analysisMeta samplingMeta updatedAt')
      .lean();

    const AIR_REPORT_TYPES = ['Air Fungi', 'Air Allergen'];
    const reports = [];
    for (const job of jobs) {
      const authorised = (job.analysisMeta || []).filter(
        (meta) => meta?.reportApprovedBy && String(meta.reportApprovedBy).trim() !== '',
      );
      const pushReport = (sampleType, metas, description) => {
        if (!metas.length) return;
        const primary = metas.slice().sort((a, b) => {
          const aTime = new Date(a.reportIssueDate || 0).getTime();
          const bTime = new Date(b.reportIssueDate || 0).getTime();
          return bTime - aTime;
        })[0];
        const sampling = (job.samplingMeta || []).find(
          (item) => item.sampleType === primary.sampleType,
        );
        const revision = metas.reduce(
          (max, meta) => Math.max(max, Number(meta.revision) || 0),
          0,
        );
        reports.push({
          id: `${job._id}-${sampleType}`,
          jobId: job._id,
          sampleType,
          date: primary.reportIssueDate || sampling?.sampleDate || primary.analysisDate || job.updatedAt,
          description,
          status: 'Authorised',
          revision,
          reportApprovedBy: primary.reportApprovedBy,
          additionalInfo: primary.reportApprovedBy
            ? `Authorised by ${primary.reportApprovedBy}`
            : undefined,
        });
      };

      pushReport(
        'Surface Fungi',
        authorised.filter((meta) => meta.sampleType === 'Surface Fungi'),
        'Mycometer Surface Fungi Report',
      );
      pushReport(
        'Air Sampling',
        authorised.filter((meta) => AIR_REPORT_TYPES.includes(meta.sampleType)),
        'Mycometer Air Sampling Report',
      );
    }

    reports.sort((a, b) => new Date(b.date) - new Date(a.date));
    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get Project Invoices
router.get('/invoices/:projectId', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const invoices = await Invoice.find({ 
      projectId: req.params.projectId,
      isDeleted: { $ne: true }
    })
      .populate('projectId', 'name projectID')
      .populate('client', 'name')
      .sort({ createdAt: -1 });

    const reports = invoices.map(invoice => ({
      id: invoice._id,
      date: invoice.date,
      type: 'invoice',
      reference: invoice.invoiceID,
      description: `Invoice for ${invoice.projectId?.name || 'Unknown Project'}`,
      status: invoice.status,
      amount: invoice.amount,
      additionalInfo: `$${Number(invoice.amount).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} • ${invoice.xeroClientName || invoice.client?.name || 'Unknown Client'}`
    }));

    res.json(reports);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Download report
router.get('/download/:type/:id', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const { type, id } = req.params;

    switch (type) {
      case 'air_monitoring':
        // Get shift data and generate air monitoring report
        const shift = await Shift.findById(id).populate('job');
        if (!shift) {
          return res.status(404).json({ message: 'Shift not found' });
        }
        
        // Redirect to the existing air monitoring report generation endpoint
        return res.redirect(`/api/pdf-docraptor-v2/generate-air-monitoring-report?shiftId=${id}`);

      case 'clearance':
      case 'enclosure_certificate': {
        // Get clearance data and generate the appropriate report
        const AsbestosClearance = require('../models/clearanceTemplates/asbestos/AsbestosClearance');
        const clearance = await AsbestosClearance.findById(id);
        if (!clearance) {
          return res.status(404).json({ message: 'Clearance not found' });
        }

        if (type === 'enclosure_certificate' || clearance.isEnclosureCertificate) {
          return res.redirect(
            `/api/pdf-docraptor-v2/download-enclosure-certificate/${id}`,
          );
        }

        // Redirect to the existing clearance report generation endpoint
        return res.redirect(`/api/pdf-docraptor-v2/generate-asbestos-clearance-v2`);
      }

      case 'fibre_id':
        // Get fibre ID job data and generate report
        const ClientSuppliedJob = require('../models/ClientSuppliedJob');
        const fibreJob = await ClientSuppliedJob.findById(id);
        if (!fibreJob) {
          return res.status(404).json({ message: 'Fibre ID job not found' });
        }
        
        // Redirect to the existing fibre ID report generation endpoint
        return res.redirect(`/api/pdf-docraptor-v2/generate-client-supplied-fibre-id`);

      case 'invoice':
        // Get invoice data and generate invoice PDF
        const invoice = await Invoice.findById(id);
        if (!invoice) {
          return res.status(404).json({ message: 'Invoice not found' });
        }
        
        // Redirect to the existing invoice generation endpoint
        return res.redirect(`/api/pdf-docraptor-v2/generate-invoice`);

      default:
        return res.status(400).json({ message: 'Invalid report type' });
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// View report
router.get('/view/:type/:id', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const { type, id } = req.params;

    switch (type) {
      case 'air_monitoring':
        // Get shift data for viewing
        const shift = await Shift.findById(id).populate('job');
        if (!shift) {
          return res.status(404).json({ message: 'Shift not found' });
        }
        
        // Return shift data for frontend viewing
        res.json({
          type: 'air_monitoring',
          data: shift,
          viewUrl: `/air-monitoring/analysis?shiftId=${id}`
        });
        break;

      case 'clearance':
        // Get clearance data for viewing
        const AsbestosClearance = require('../models/clearanceTemplates/asbestos/AsbestosClearance');
        const clearance = await AsbestosClearance.findById(id).populate('projectId');
        if (!clearance) {
          return res.status(404).json({ message: 'Clearance not found' });
        }
        
        // Return clearance data for frontend viewing
        res.json({
          type: 'clearance',
          data: clearance,
          viewUrl: `/clearances/${id}`
        });
        break;

      case 'fibre_id':
        // Get fibre ID job data for viewing
        const ClientSuppliedJob = require('../models/ClientSuppliedJob');
        const fibreJob = await ClientSuppliedJob.findById(id).populate('projectId');
        if (!fibreJob) {
          return res.status(404).json({ message: 'Fibre ID job not found' });
        }
        
        // Return fibre ID job data for frontend viewing
        res.json({
          type: 'fibre_id',
          data: fibreJob,
          viewUrl: `/fibre-id/client-supplied/${id}/samples`
        });
        break;

      case 'invoice':
        // Get invoice data for viewing
        const invoice = await Invoice.findById(id).populate('projectId').populate('client');
        if (!invoice) {
          return res.status(404).json({ message: 'Invoice not found' });
        }
        
        // Return invoice data for frontend viewing
        res.json({
          type: 'invoice',
          data: invoice,
          viewUrl: `/invoices/edit/${id}`
        });
        break;

      default:
        return res.status(400).json({ message: 'Invalid report type' });
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Print report
router.get('/print/:type/:id', auth, checkPermission(['projects.view']), async (req, res) => {
  try {
    const { type, id } = req.params;

    switch (type) {
      case 'air_monitoring':
        // Get shift data and generate air monitoring report for printing
        const shift = await Shift.findById(id).populate('job');
        if (!shift) {
          return res.status(404).json({ message: 'Shift not found' });
        }
        
        // Redirect to the existing air monitoring report generation endpoint with print flag
        return res.redirect(`/api/pdf-docraptor-v2/generate-air-monitoring-report?shiftId=${id}&print=true`);

      case 'clearance':
      case 'enclosure_certificate': {
        // Get clearance data and generate the appropriate report for printing
        const AsbestosClearance = require('../models/clearanceTemplates/asbestos/AsbestosClearance');
        const clearance = await AsbestosClearance.findById(id);
        if (!clearance) {
          return res.status(404).json({ message: 'Clearance not found' });
        }

        if (type === 'enclosure_certificate' || clearance.isEnclosureCertificate) {
          return res.redirect(
            `/api/pdf-docraptor-v2/download-enclosure-certificate/${id}`,
          );
        }

        // Redirect to the existing clearance report generation endpoint with print flag
        return res.redirect(`/api/pdf-docraptor-v2/generate-asbestos-clearance-v2?print=true`);
      }

      case 'fibre_id':
        // Get fibre ID job data and generate report for printing
        const ClientSuppliedJob = require('../models/ClientSuppliedJob');
        const fibreJob = await ClientSuppliedJob.findById(id);
        if (!fibreJob) {
          return res.status(404).json({ message: 'Fibre ID job not found' });
        }
        
        // Redirect to the existing fibre ID report generation endpoint with print flag
        return res.redirect(`/api/pdf-docraptor-v2/generate-client-supplied-fibre-id?print=true`);

      case 'invoice':
        // Get invoice data and generate invoice PDF for printing
        const invoice = await Invoice.findById(id);
        if (!invoice) {
          return res.status(404).json({ message: 'Invoice not found' });
        }
        
        // Redirect to the existing invoice generation endpoint with print flag
        return res.redirect(`/api/pdf-docraptor-v2/generate-invoice?print=true`);

      default:
        return res.status(400).json({ message: 'Invalid report type' });
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;