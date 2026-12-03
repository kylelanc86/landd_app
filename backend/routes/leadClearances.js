const express = require("express");
const router = express.Router();
const LeadClearance = require("../models/clearanceTemplates/lead/LeadClearance");
const LeadRemovalJob = require("../models/LeadRemovalJob");
const User = require("../models/User");
const auth = require("../middleware/auth");
const checkPermission = require("../middleware/checkPermission");
const { sendMail } = require("../services/mailer");
const {
  notifyClearanceAuthorisationRequesterOnApproval,
  resolveLeadClearanceJobUrl,
} = require("../services/reportAuthorisationNotificationService");
const { formatDateSydney } = require("../utils/dateUtils");
const {
  sanitizePlanAppendixList,
  syncLegacySitePlanFieldsFromAppendices,
} = require("../utils/sitePlanAppendices");
const {
  applyClearanceOmitToPlain,
  parseClearanceOmitQuery,
  stripItemPhotographBlobs,
} = require("../utils/clearancePhotoOmit");
const {
  buildLeadClearanceFilename,
  toReportReference,
} = require("../utils/reportFilenames");
const {
  hasNonEmptyApproval,
  reportableShiftFindFilter,
  reopenRemovalJob,
  invalidateProjectReportCategories,
} = require("../utils/reportReviseHelpers");
const {
  readRevisionRequest,
  archiveSupersededPdf,
  rollbackArchive,
  sendRevisionError,
  notifyEmployeeRevision,
  REPORT_LABELS,
} = require("../services/reportRevisionService");
const { removeClearancePdfFileIfExists } = require("../utils/clearanceStoredPdf");

// Use same permission names as asbestos for role consistency
const permView = "asbestos.view";
const permCreate = "asbestos.create";
const permEdit = "asbestos.edit";
const permDelete = "asbestos.delete";

/** Clear persisted PDF fields when clearance content changes so the UI shows Generate instead of Download. */
function clearClearancePdfFields(clearance) {
  removeClearancePdfFileIfExists(clearance.mergedPdfPath);
  const pdfFields = ["pdfDownloadUrl", "pdfJobId", "pdfReadyAt", "pdfFilename", "mergedPdfPath", "pdfBuffer"];
  pdfFields.forEach((field) => {
    clearance[field] = undefined;
    clearance.markModified(field);
  });
}

// Get all lead clearances with filtering
router.get("/", auth, checkPermission(permView), async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      status,
      projectId,
      leadRemovalJobId,
      sortBy = "createdAt",
      sortOrder = "desc",
    } = req.query;

    const filter = {};
    if (status) {
      filter.status = status.includes(",") ? { $in: status.split(",") } : status;
    }
    if (projectId) filter.projectId = projectId;
    if (leadRemovalJobId) filter.leadRemovalJobId = leadRemovalJobId;

    const sortOptions = {};
    sortOptions[sortBy] = sortOrder === "desc" ? -1 : 1;

    const clearances = await LeadClearance.find(filter)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName")
      .populate("updatedBy", "firstName lastName")
      .sort(sortOptions)
      .limit(limit * 1)
      .skip((page - 1) * limit)
      .exec();

    const count = await LeadClearance.countDocuments(filter);
    const slimClearances = clearances.map((c) =>
      applyClearanceOmitToPlain(c, {
        omitPhotoData: true,
        omitPlanFiles: true,
        omitEnclosurePhotos: true,
      }),
    );
    res.json({
      clearances: slimClearances,
      totalPages: Math.ceil(count / limit),
      currentPage: page,
      totalCount: count,
    });
  } catch (error) {
    console.error("Error fetching lead clearances:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Get lead monitoring shift reports for a project
router.get(
  "/air-monitoring-reports/:projectId",
  auth,
  checkPermission(permView),
  async (req, res) => {
    try {
      const mongoose = require("mongoose");
      const { projectId } = req.params;

      if (!mongoose.Types.ObjectId.isValid(projectId)) {
        return res.status(400).json({ message: "Invalid project ID" });
      }
      const projectObjectId = new mongoose.Types.ObjectId(projectId);
      const Shift = require("../models/Shift");

      const allJobs = await LeadRemovalJob.find({ projectId: projectObjectId })
        .populate("projectId", "name projectID");

      const airMonitoringReports = [];

      for (const job of allJobs) {
        const shifts = await Shift.find({
          job: job._id,
          jobModel: "LeadRemovalJob",
          ...reportableShiftFindFilter(["analysis_complete", "shift_complete"]),
        })
          .populate("supervisor", "firstName lastName")
          .populate("defaultSampler", "firstName lastName");

        shifts.forEach((shift) => {
          airMonitoringReports.push({
            _id: shift._id,
            name: shift.name,
            date: shift.date,
            status: shift.status,
            reportApprovedBy: shift.reportApprovedBy,
            reportIssueDate: shift.reportIssueDate,
            supervisor: shift.supervisor,
            defaultSampler: shift.defaultSampler,
            revision: shift.revision || 0,
            jobName: job.projectName || "Lead Removal Job",
            jobId: job._id,
            projectName: job.projectId?.name,
            projectId: job.projectId?._id,
            leadAbatementContractor: job.leadAbatementContractor || null,
          });
        });
      }

      airMonitoringReports.sort((a, b) => new Date(b.date) - new Date(a.date));
      res.json(airMonitoringReports);
    } catch (error) {
      console.error("Error fetching lead air monitoring reports:", error);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// Get lead monitoring shift reports for a specific lead removal job
router.get(
  "/air-monitoring-reports-by-job/:jobId",
  auth,
  checkPermission(permView),
  async (req, res) => {
    try {
      const { jobId } = req.params;
      const Shift = require("../models/Shift");

      const leadRemovalJob = await LeadRemovalJob.findById(jobId);
      if (!leadRemovalJob) {
        return res.status(404).json({ message: "Lead removal job not found" });
      }

      const shifts = await Shift.find({
        job: jobId,
        jobModel: "LeadRemovalJob",
        ...reportableShiftFindFilter(["analysis_complete", "shift_complete"]),
      }).populate("defaultSampler", "firstName lastName");

      const leadMonitoringReports = shifts.map((shift) => ({
        _id: shift._id,
        name: shift.name,
        date: shift.date,
        status: shift.status,
        reportApprovedBy: shift.reportApprovedBy,
        reportIssueDate: shift.reportIssueDate,
        leadAbatementContractor: leadRemovalJob.leadAbatementContractor,
        defaultSampler: shift.defaultSampler,
        descriptionOfWorks: shift.descriptionOfWorks,
        revision: shift.revision || 0,
        jobId,
      }));

      leadMonitoringReports.sort((a, b) => new Date(b.date) - new Date(a.date));
      res.json(leadMonitoringReports);
    } catch (error) {
      console.error("Error fetching lead monitoring reports by job:", error);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// Get lead clearance by ID
// Query: omitPhotoData, omitPlanFiles, keepEnclosurePhotos
router.get("/:id", auth, checkPermission(permView), async (req, res) => {
  try {
    const omitOpts = parseClearanceOmitQuery(req.query);
    const clearance = await LeadClearance.findById(req.params.id)
      .populate({
        path: "projectId",
        select: "projectID name client address",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName")
      .populate("updatedBy", "firstName lastName")
      .populate("revisionReasons.revisedBy", "firstName lastName");

    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    if (
      omitOpts.omitPhotoData ||
      omitOpts.omitPlanFiles ||
      omitOpts.omitEnclosurePhotos
    ) {
      return res.json(applyClearanceOmitToPlain(clearance, omitOpts));
    }
    res.json(clearance);
  } catch (error) {
    console.error("Error fetching lead clearance:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Create new lead clearance
router.post("/", auth, checkPermission(permCreate), async (req, res) => {
  try {
    const {
      projectId,
      leadRemovalJobId,
      clearanceDate,
      inspectionTime,
      status,
      secondaryHeader,
      consultant,
      leadAbatementContractor,
      jurisdiction: bodyJurisdiction,
      leadMonitoring,
      jobSpecificExclusions,
      notes,
      descriptionOfWorks,
      vehicleEquipmentDescription,
      useComplexTemplate,
    } = req.body;

    let jurisdiction = bodyJurisdiction;
    if (jurisdiction === undefined && leadRemovalJobId) {
      const job = await LeadRemovalJob.findById(leadRemovalJobId).select("jurisdiction").lean();
      if (job && job.jurisdiction) jurisdiction = job.jurisdiction;
    }
    if (jurisdiction === undefined) jurisdiction = "ACT";

    let sequenceNumber = 1;
    if (clearanceDate && projectId) {
      try {
        const d = new Date(clearanceDate);
        const startOfDay = new Date(d);
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(d);
        endOfDay.setHours(23, 59, 59, 999);
        const existing = await LeadClearance.find({
          projectId,
          clearanceDate: { $gte: startOfDay, $lte: endOfDay },
        })
          .select("sequenceNumber")
          .lean();
        if (existing.length > 0) {
          const max = existing.reduce(
            (m, c) => Math.max(m, c.sequenceNumber || 1),
            0
          );
          sequenceNumber = max + 1;
        }
      } catch (e) {
        console.error("Error calculating sequence number:", e);
      }
    }

    const clearance = new LeadClearance({
      projectId,
      ...(leadRemovalJobId && { leadRemovalJobId }),
      clearanceDate,
      inspectionTime,
      status: status || "in progress",
      secondaryHeader: secondaryHeader || "",
      consultant: consultant || "",
      leadAbatementContractor: leadAbatementContractor || "",
      jurisdiction: jurisdiction || null,
      leadMonitoring: leadMonitoring || false,
      jobSpecificExclusions: jobSpecificExclusions || null,
      notes: notes || null,
      descriptionOfWorks: descriptionOfWorks || null,
      vehicleEquipmentDescription: vehicleEquipmentDescription || null,
      useComplexTemplate: useComplexTemplate || false,
      sequenceNumber,
      createdBy: req.user.id,
    });

    const saved = await clearance.save();
    const populated = await LeadClearance.findById(saved._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName");

    res.status(201).json(populated);
  } catch (error) {
    console.error("Error creating lead clearance:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Update lead clearance
router.put("/:id", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const {
      projectId,
      leadRemovalJobId,
      clearanceDate,
      inspectionTime,
      status,
      secondaryHeader,
      consultant,
      leadAbatementContractor,
      jurisdiction,
      leadMonitoring,
      leadMonitoringReports,
      jobSpecificExclusions,
      notes,
      descriptionOfWorks,
      revision,
      revisionReasons,
      vehicleEquipmentDescription,
      useComplexTemplate,
      items,
      sitePlan,
      sitePlanFile,
      sitePlanSource,
      sitePlanLegend,
      sitePlanLegendTitle,
      sitePlanFigureTitle,
      sitePlanAppendices,
    } = req.body;

    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    if (projectId !== undefined) clearance.projectId = projectId;
    if (leadRemovalJobId !== undefined)
      clearance.leadRemovalJobId = leadRemovalJobId || null;
    if (clearanceDate !== undefined) clearance.clearanceDate = clearanceDate;
    if (inspectionTime !== undefined)
      clearance.inspectionTime = inspectionTime;
    if (status !== undefined) clearance.status = status;
    if (secondaryHeader !== undefined)
      clearance.secondaryHeader = secondaryHeader;
    if (consultant !== undefined) clearance.consultant = consultant;
    if (leadAbatementContractor !== undefined)
      clearance.leadAbatementContractor = leadAbatementContractor;
    if (jurisdiction !== undefined) clearance.jurisdiction = jurisdiction;
    if (leadMonitoring !== undefined) clearance.leadMonitoring = leadMonitoring;
    if (leadMonitoringReports !== undefined)
      clearance.leadMonitoringReports = leadMonitoringReports;
    if (jobSpecificExclusions !== undefined)
      clearance.jobSpecificExclusions = jobSpecificExclusions;
    if (notes !== undefined) clearance.notes = notes;
    if (descriptionOfWorks !== undefined) clearance.descriptionOfWorks = descriptionOfWorks;
    if (revision !== undefined) clearance.revision = revision;
    if (revisionReasons !== undefined)
      clearance.revisionReasons = revisionReasons;
    if (vehicleEquipmentDescription !== undefined)
      clearance.vehicleEquipmentDescription = vehicleEquipmentDescription;
    if (useComplexTemplate !== undefined)
      clearance.useComplexTemplate = useComplexTemplate;
    if (items !== undefined) clearance.items = items;
    if (sitePlan !== undefined) clearance.sitePlan = sitePlan;
    if (sitePlanFile !== undefined) clearance.sitePlanFile = sitePlanFile;
    if (sitePlanLegend !== undefined) {
      clearance.sitePlanLegend = sitePlanLegend;
      clearance.markModified("sitePlanLegend");
    }
    if (sitePlanLegendTitle !== undefined) {
      clearance.sitePlanLegendTitle = sitePlanLegendTitle;
    }
    if (sitePlanFigureTitle !== undefined) {
      clearance.sitePlanFigureTitle = sitePlanFigureTitle;
    } else if (
      (sitePlan !== undefined && sitePlan) ||
      (sitePlanFile !== undefined && sitePlanFile)
    ) {
      if (!clearance.sitePlanFigureTitle) {
        clearance.sitePlanFigureTitle = "Lead Clearance Site Plan";
      }
    }
    if (sitePlanSource && ["uploaded", "drawn"].includes(sitePlanSource)) {
      clearance.sitePlanSource = sitePlanSource;
    } else if (sitePlanSource === null) {
      clearance.sitePlanSource = undefined;
    }
    if (sitePlanAppendices !== undefined) {
      const sanitized = sanitizePlanAppendixList(sitePlanAppendices);
      clearance.sitePlanAppendices = sanitized;
      clearance.markModified("sitePlanAppendices");
      syncLegacySitePlanFieldsFromAppendices(clearance, sanitized);
      if (sanitized.length > 0) {
        clearance.markModified("sitePlanLegend");
      }
    }
    clearance.updatedBy = req.user.id;

    clearClearancePdfFields(clearance);
    const updated = await clearance.save();

    if (['complete', 'Site Work Complete'].includes(updated.status)) {
      try {
        const {
          addReportCategories,
          REPORT_CATEGORIES,
        } = require('../services/projectReportCategoriesService');
        await addReportCategories(updated.projectId, REPORT_CATEGORIES.LEAD_REMOVAL);
      } catch (err) {
        console.error('Error updating report categories for lead clearance:', err);
      }
    }

    const populated = await LeadClearance.findById(updated._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName")
      .populate("updatedBy", "firstName lastName");

    res.json(populated);
  } catch (error) {
    console.error("Error updating lead clearance:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Upload lead monitoring report(s) - supports single or multiple reports
router.post(
  "/:id/lead-monitoring-report",
  auth,
  checkPermission(permEdit),
  async (req, res) => {
    try {
      const { reports, leadMonitoring } = req.body;

      const clearance = await LeadClearance.findById(req.params.id);
      if (!clearance) {
        return res.status(404).json({ message: "Lead clearance not found" });
      }

      if (leadMonitoring !== undefined) {
        clearance.leadMonitoring = leadMonitoring;
      }
      clearance.updatedBy = req.user.id;

      if (Array.isArray(reports) && reports.length > 0) {
        const sorted = [...reports].sort(
          (a, b) => new Date(a.shiftDate || 0) - new Date(b.shiftDate || 0),
        );
        clearance.leadMonitoringReports = sorted.map((r) => ({
          reportData: r.reportData,
          shiftDate: r.shiftDate,
          shiftId: r.shiftId,
        }));
      }

      clearClearancePdfFields(clearance);
      const updatedClearance = await clearance.save();

      const populatedClearance = await LeadClearance.findById(updatedClearance._id)
        .populate({
          path: "projectId",
          select: "projectID name client",
          populate: { path: "client", select: "name" },
        })
        .populate("createdBy", "firstName lastName")
        .populate("updatedBy", "firstName lastName");

      res.json(populatedClearance);
    } catch (error) {
      console.error("Error uploading lead monitoring report:", error);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// PATCH - report viewed
router.patch("/:id", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const { reportViewedAt } = req.body;
    if (reportViewedAt === undefined) {
      return res.status(400).json({ message: "reportViewedAt is required" });
    }
    const clearance = await LeadClearance.findByIdAndUpdate(
      req.params.id,
      { reportViewedAt: reportViewedAt ? new Date(reportViewedAt) : null },
      { new: true }
    );
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    res.json(clearance);
  } catch (error) {
    console.error("Error updating lead clearance reportViewedAt:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// PATCH status
router.patch("/:id/status", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const { status } = req.body;
    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    clearance.status = status;
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    const updated = await clearance.save();

    if (['complete', 'Site Work Complete'].includes(updated.status)) {
      try {
        const {
          addReportCategories,
          REPORT_CATEGORIES,
        } = require('../services/projectReportCategoriesService');
        await addReportCategories(updated.projectId, REPORT_CATEGORIES.LEAD_REMOVAL);
      } catch (err) {
        console.error('Error updating report categories for lead clearance:', err);
      }
    }

    const populated = await LeadClearance.findById(updated._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName")
      .populate("updatedBy", "firstName lastName");
    res.json(populated);
  } catch (error) {
    console.error("Error updating lead clearance status:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Delete lead clearance
router.delete("/:id", auth, checkPermission(permDelete), async (req, res) => {
  try {
    const clearance = await LeadClearance.findByIdAndDelete(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    res.json({ message: "Lead clearance deleted successfully" });
  } catch (error) {
    console.error("Error deleting lead clearance:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// POST /api/lead-clearances/:id/revise-report — from Project Reports
router.post("/:id/revise-report", auth, checkPermission(permEdit), async (req, res) => {
  let archive = null;
  let saved = false;
  try {
    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const completeLike = ["complete", "Site Work Complete"].includes(clearance.status);
    if (!completeLike && !hasNonEmptyApproval(clearance.reportApprovedBy)) {
      return res.status(400).json({
        message: "This report cannot be revised from Project Reports until it is complete or authorised.",
        unchanged: true,
      });
    }

    const request = readRevisionRequest(req);
    const currentRevision = typeof clearance.revision === "number" ? clearance.revision : 0;
    if (!request.informal) {
      archive = await archiveSupersededPdf({
        reportType: "lead_clearance",
        reportId: clearance._id,
        reportKey: "lead_clearance",
        projectId: clearance.projectId,
        currentRevision,
        reason: request.reason,
        revisedBy: req.user._id || req.user.id,
        pdfBuffer: request.pdfBuffer,
        filename: request.filename,
        issuedAt: clearance.reportIssueDate,
        approvedBy: clearance.reportApprovedBy,
      });
      const newRevision = currentRevision + 1;
      clearance.revision = newRevision;
      clearance.revisionReasons = [
        ...(clearance.revisionReasons || []),
        {
          revisionNumber: newRevision,
          reason: request.reason,
          revisedBy: req.user.id,
          revisedAt: new Date(),
        },
      ];
    }
    clearance.status = "in progress";
    clearance.reportApprovedBy = undefined;
    clearance.authorisationRequestedBy = undefined;
    clearance.authorisationRequestedByEmail = undefined;
    clearance.reportViewedAt = undefined;
    clearance.reportIssueDate = undefined;
    clearance.reportReference = undefined;
    clearance.markModified("reportApprovedBy");
    clearance.markModified("reportIssueDate");
    clearance.markModified("reportReference");
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    await clearance.save();
    saved = true;
    await LeadClearance.updateOne(
      { _id: clearance._id },
      {
        $unset: {
          reportApprovedBy: 1,
          authorisationRequestedBy: 1,
          authorisationRequestedByEmail: 1,
          reportViewedAt: 1,
          reportIssueDate: 1,
          reportReference: 1,
        },
      },
    );

    await reopenRemovalJob({
      jobId: clearance.leadRemovalJobId,
      jobModel: "LeadRemovalJob",
      projectId: clearance.projectId,
    });
    await invalidateProjectReportCategories(clearance.projectId);

    const notificationWarning = request.informal
      ? null
      : await notifyEmployeeRevision({
          user: req.user,
          projectId: clearance.projectId,
          reportLabel: REPORT_LABELS.lead_clearance,
          revisionNumber: currentRevision + 1,
          reason: request.reason,
        });
    res.json({
      message: request.informal
        ? "Lead clearance report reopened for editing without a new revision. The removal job is back in progress — re-authorise when ready."
        : "Lead clearance report reopened for editing. The removal job is back in progress — re-authorise when ready.",
      notificationWarning,
      clearance,
    });
  } catch (error) {
    if (!saved) await rollbackArchive(archive);
    return sendRevisionError(res, error);
  }
});

// Authorise report (parity with asbestos)
router.post("/:id/authorise", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const clearance = await LeadClearance.findById(req.params.id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      });
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    if (clearance.status !== "complete") {
      return res.status(400).json({
        message: "Clearance must be complete before authorising the report",
      });
    }
    if (clearance.reportApprovedBy) {
      return res.status(400).json({
        message: "Report has already been authorised",
      });
    }
    const wasAlreadyAuthorised = Boolean(clearance.reportApprovedBy);
    const approver =
      req.user?.firstName && req.user?.lastName
        ? `${req.user.firstName} ${req.user.lastName}`
        : req.user?.email || "Unknown";
    clearance.reportApprovedBy = approver;
    if (!clearance.reportIssueDate) {
      clearance.reportIssueDate = new Date();
    }
    if (!clearance.reportReference) {
      clearance.reportReference = toReportReference(
        buildLeadClearanceFilename({
          projectId: clearance.projectId?.projectID || "Unknown",
          siteName: clearance.projectId?.name || "Unknown",
          reportIssueDate: clearance.reportIssueDate,
          sequenceNumber: clearance.sequenceNumber,
          includeRevision: false,
          includeExtension: false,
        }),
      );
    }
    clearance.updatedBy = req.user.id;
    // Drop the pre-authorisation PDF so the regenerated report (with the approver
    // on the version-control page) is the copy that gets stored and downloaded.
    clearClearancePdfFields(clearance);
    const updated = await clearance.save();
    const populatedForEmail = await LeadClearance.findById(updated._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      });

    await notifyClearanceAuthorisationRequesterOnApproval({
      clearance: populatedForEmail || updated,
      wasAlreadyAuthorised,
      approverName: approver,
      reportTypeLabel: "Lead clearance",
      resolveJobUrl: resolveLeadClearanceJobUrl,
    });
    const populated = await LeadClearance.findById(updated._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName")
      .populate("updatedBy", "firstName lastName");
    res.json(populated);
  } catch (error) {
    console.error("Error authorising lead clearance:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Get lead clearance sampling (pre-works and validation samples)
router.get("/:id/sampling", auth, checkPermission(permView), async (req, res) => {
  try {
    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    const sampling = clearance.sampling || {};
    res.json({
      preWorksSamples: Array.isArray(sampling.preWorksSamples) ? sampling.preWorksSamples : [],
      validationSamples: Array.isArray(sampling.validationSamples) ? sampling.validationSamples : [],
    });
  } catch (error) {
    console.error("Error fetching lead clearance sampling:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Update lead clearance sampling (pre-works and validation samples)
router.patch("/:id/sampling", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const { preWorksSamples, validationSamples } = req.body;
    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    if (!clearance.sampling) clearance.sampling = {};
    if (Array.isArray(preWorksSamples)) clearance.sampling.preWorksSamples = preWorksSamples;
    if (Array.isArray(validationSamples)) clearance.sampling.validationSamples = validationSamples;
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    await clearance.save();
    res.json({
      preWorksSamples: clearance.sampling.preWorksSamples || [],
      validationSamples: clearance.sampling.validationSamples || [],
    });
  } catch (error) {
    console.error("Error updating lead clearance sampling:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Get lead clearance items (embedded in clearance document)
// Query: omitPhotoData=1 strips photograph base64
router.get("/:id/items", auth, checkPermission(permView), async (req, res) => {
  try {
    const omitPhotoData =
      req.query.omitPhotoData === "1" || req.query.omitPhotoData === "true";
    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    if (!omitPhotoData) {
      return res.json(clearance.items || []);
    }
    const items = (clearance.items || []).map((item) =>
      typeof item.toObject === "function" ? item.toObject() : { ...item },
    );
    stripItemPhotographBlobs(items);
    res.json(items);
  } catch (error) {
    console.error("Error fetching lead clearance items:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Full image payloads for one lead clearance item's photos
router.get(
  "/:id/items/:itemId/photos/data",
  auth,
  checkPermission(permView),
  async (req, res) => {
    try {
      const clearance = await LeadClearance.findById(req.params.id).select("items");
      if (!clearance) {
        return res.status(404).json({ message: "Lead clearance not found" });
      }
      const item = clearance.items.id(req.params.itemId);
      if (!item) {
        return res.status(404).json({ message: "Clearance item not found" });
      }
      const photographs = (item.photographs || []).map((p) => ({
        _id: p._id,
        data: p.data,
        fullResolutionData: p.fullResolutionData,
      }));
      res.json({ photographs });
    } catch (error) {
      console.error("Error fetching lead clearance item photo data:", error);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// Add lead clearance item (no asbestosType)
router.post("/:id/items", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const { locationDescription, levelFloor, roomArea, worksCompleted, leadValidationType, samples, notes } = req.body;

    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const newItem = {
      locationDescription: locationDescription || "",
      levelFloor: levelFloor || "",
      roomArea: roomArea || "",
      worksCompleted: worksCompleted || "",
      leadValidationType: leadValidationType || "",
      samples: Array.isArray(samples) ? samples : [],
      photographs: [],
      notes: notes || "",
    };

    clearance.items.push(newItem);
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    const updatedClearance = await clearance.save();

    const populated = await LeadClearance.findById(updatedClearance._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName")
      .populate("updatedBy", "firstName lastName");

    res.status(201).json(populated);
  } catch (error) {
    console.error("Error adding lead clearance item:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Update lead clearance item
router.put("/:id/items/:itemId", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const { locationDescription, levelFloor, roomArea, worksCompleted, leadValidationType, samples, notes } = req.body;

    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const itemIndex = clearance.items.findIndex((item) => item._id.toString() === req.params.itemId);
    if (itemIndex === -1) {
      return res.status(404).json({ message: "Clearance item not found" });
    }

    const existingItem = clearance.items[itemIndex];
    if (locationDescription !== undefined) existingItem.locationDescription = locationDescription;
    if (levelFloor !== undefined) existingItem.levelFloor = levelFloor;
    if (roomArea !== undefined) existingItem.roomArea = roomArea;
    if (worksCompleted !== undefined) existingItem.worksCompleted = worksCompleted;
    if (leadValidationType !== undefined) existingItem.leadValidationType = leadValidationType || "";
    if (samples !== undefined) existingItem.samples = Array.isArray(samples) ? samples : [];
    if (notes !== undefined) existingItem.notes = notes;

    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    const updatedClearance = await clearance.save();

    const populated = await LeadClearance.findById(updatedClearance._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName")
      .populate("updatedBy", "firstName lastName");

    res.json(populated);
  } catch (error) {
    console.error("Error updating lead clearance item:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Delete lead clearance item
router.delete("/:id/items/:itemId", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const itemIndex = clearance.items.findIndex((item) => item._id.toString() === req.params.itemId);
    if (itemIndex === -1) {
      return res.status(404).json({ message: "Clearance item not found" });
    }

    clearance.items.splice(itemIndex, 1);
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    const updatedClearance = await clearance.save();

    const populated = await LeadClearance.findById(updatedClearance._id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName")
      .populate("updatedBy", "firstName lastName");

    res.json(populated);
  } catch (error) {
    console.error("Error deleting lead clearance item:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Add photo to lead clearance item
router.post("/:id/items/:itemId/photos", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const { photoData, includeInReport = true } = req.body;

    if (!photoData) {
      return res.status(400).json({ message: "Photo data is required" });
    }

    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const item = clearance.items.id(req.params.itemId);
    if (!item) {
      return res.status(404).json({ message: "Clearance item not found" });
    }

    if (!item.photographs) {
      item.photographs = [];
    }

    const existingPhotoNumbers = item.photographs.map((p) => p.photoNumber || 0);
    const nextPhotoNumber = existingPhotoNumbers.length > 0 ? Math.max(...existingPhotoNumbers) + 1 : 1;

    item.photographs.push({
      data: photoData,
      includeInReport,
      uploadedAt: new Date(),
      photoNumber: nextPhotoNumber,
    });

    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    await clearance.save();

    res.status(201).json(item);
  } catch (error) {
    console.error("Error adding photo to lead clearance item:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Replace photo image data (e.g. after client-side rotate)
router.patch("/:id/items/:itemId/photos/:photoId", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const { photoData } = req.body;
    if (photoData === undefined || photoData === null || String(photoData).trim() === "") {
      return res.status(400).json({ message: "photoData is required" });
    }

    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const item = clearance.items.id(req.params.itemId);
    if (!item) {
      return res.status(404).json({ message: "Clearance item not found" });
    }

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) {
      return res.status(404).json({ message: "Photo not found" });
    }

    photo.data = photoData;
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    await clearance.save();

    res.json({ message: "Photo updated successfully", item });
  } catch (error) {
    console.error("Error updating lead clearance photo:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Delete photo from lead clearance item
router.delete("/:id/items/:itemId/photos/:photoId", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const item = clearance.items.id(req.params.itemId);
    if (!item) {
      return res.status(404).json({ message: "Clearance item not found" });
    }

    const photoIndex = item.photographs.findIndex((p) => p._id.toString() === req.params.photoId);
    if (photoIndex === -1) {
      return res.status(404).json({ message: "Photo not found" });
    }

    item.photographs.splice(photoIndex, 1);
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    await clearance.save();

    res.json({ message: "Photo deleted successfully", item });
  } catch (error) {
    console.error("Error deleting photo from lead clearance item:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Toggle photo inclusion in report
router.patch("/:id/items/:itemId/photos/:photoId/toggle", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const item = clearance.items.id(req.params.itemId);
    if (!item) {
      return res.status(404).json({ message: "Clearance item not found" });
    }

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) {
      return res.status(404).json({ message: "Photo not found" });
    }

    photo.includeInReport = !photo.includeInReport;
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    await clearance.save();

    res.json({ message: "Photo inclusion toggled successfully", item });
  } catch (error) {
    console.error("Error toggling photo inclusion:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Update photo description
router.patch("/:id/items/:itemId/photos/:photoId/description", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const { description } = req.body;

    const clearance = await LeadClearance.findById(req.params.id);
    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }

    const item = clearance.items.id(req.params.itemId);
    if (!item) {
      return res.status(404).json({ message: "Clearance item not found" });
    }

    const photo = item.photographs.id(req.params.photoId);
    if (!photo) {
      return res.status(404).json({ message: "Photo not found" });
    }

    photo.description = description !== undefined ? description : photo.description;
    clearance.updatedBy = req.user.id;
    clearClearancePdfFields(clearance);
    await clearance.save();

    res.json({ message: "Photo description updated", item });
  } catch (error) {
    console.error("Error updating photo description:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Send for authorisation (parity with asbestos: save, respond immediately, send emails in background)
router.post("/:id/send-for-authorisation", auth, checkPermission(permEdit), async (req, res) => {
  try {
    const clearance = await LeadClearance.findById(req.params.id)
      .populate({
        path: "projectId",
        select: "projectID name client",
        populate: { path: "client", select: "name" },
      })
      .populate("createdBy", "firstName lastName");

    if (!clearance) {
      return res.status(404).json({ message: "Lead clearance not found" });
    }
    if (clearance.status !== "complete") {
      return res.status(400).json({
        message: "Clearance must be complete before sending for authorisation",
      });
    }
    if (clearance.reportApprovedBy) {
      return res.status(400).json({
        message: "Report has already been authorised",
      });
    }

    const reportProoferUsers = await User.find({
      reportProofer: true,
      isActive: true,
    }).select("firstName lastName email");

    if (reportProoferUsers.length === 0) {
      return res.status(400).json({
        message: "No report proofer users found",
      });
    }

    const projectName = clearance.projectId?.name || "Unknown Project";
    const projectID = clearance.projectId?.projectID || "N/A";
    const clientName = clearance.projectId?.client?.name || "the client";
    const requesterName =
      req.user?.firstName && req.user?.lastName
        ? `${req.user.firstName} ${req.user.lastName}`
        : req.user?.email || "A user";

    clearance.authorisationRequestedBy = req.user.id;
    clearance.authorisationRequestedByEmail = req.user?.email || null;
    clearance.updatedBy = req.user.id;
    await clearance.save();

    const clearanceDate = clearance.clearanceDate
      ? formatDateSydney(clearance.clearanceDate)
      : "N/A";
    const clearanceTypeLabel = "Lead clearance";

    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
    let jobId = clearance.leadRemovalJobId
      ? clearance.leadRemovalJobId.toString()
      : null;
    if (!jobId && clearance.projectId) {
      const projectId =
        clearance.projectId._id?.toString() || clearance.projectId?.toString();
      const job = await LeadRemovalJob.findOne({ projectId })
        .select("_id")
        .sort({ createdAt: -1 })
        .lean();
      jobId = job?._id?.toString();
    }
    const clearanceUrl = jobId
      ? `${frontendUrl}/lead-removal/jobs/${jobId}/details`
      : `${frontendUrl}/projects`;

    // Respond immediately; send emails in the background (consistent with asbestos)
    const emailPayload = {
      sendMail,
      reportProoferUsers,
      projectID,
      clearanceTypeLabel,
      projectName,
      clientName,
      clearanceDate,
      requesterName,
      clearanceUrl,
    };
    setImmediate(() => {
      Promise.all(
        emailPayload.reportProoferUsers.map(async (user) => {
          await emailPayload.sendMail({
            to: user.email,
            subject: `Report Authorisation Required - ${emailPayload.projectID}: ${emailPayload.clearanceTypeLabel}`,
            text: `
A lead clearance report is ready for authorisation.

Project: ${emailPayload.projectName} (${emailPayload.projectID})
Client: ${emailPayload.clientName}
Clearance Type: ${emailPayload.clearanceTypeLabel}
Clearance Date: ${emailPayload.clearanceDate}
Requested by: ${emailPayload.requesterName}

Review the report at: ${emailPayload.clearanceUrl}
            `.trim(),
            html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
              <div style="margin-bottom: 30px;">
                <h1 style="color: rgb(25, 138, 44); font-size: 24px; margin: 0; padding: 0;">L&D Consulting App</h1>
              </div>
              <div style="color: #333; line-height: 1.6;">
                <h2 style="color: rgb(25, 138, 44); margin-bottom: 20px;">Report Authorisation Required</h2>
                <p>Hello ${user.firstName},</p>
                <p>A lead clearance report is ready for your authorisation:</p>
                <div style="background-color: #f5f5f5; padding: 15px; border-radius: 4px; margin: 20px 0;">
                  <p style="margin: 5px 0;"><strong>Project:</strong> ${emailPayload.projectName}</p>
                  <p style="margin: 5px 0;"><strong>Project ID:</strong> ${emailPayload.projectID}</p>
                  <p style="margin: 5px 0;"><strong>Client:</strong> ${emailPayload.clientName}</p>
                  <p style="margin: 5px 0;"><strong>Clearance Type:</strong> ${emailPayload.clearanceTypeLabel}</p>
                  <p style="margin: 5px 0;"><strong>Clearance Date:</strong> ${emailPayload.clearanceDate}</p>
                  <p style="margin: 5px 0;"><strong>Requested by:</strong> ${emailPayload.requesterName}</p>
                </div>
                <div style="text-align: center; margin: 30px 0;">
                  <a href="${emailPayload.clearanceUrl}" style="background-color: rgb(25, 138, 44); color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Review Report</a>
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
        console.error("Background send authorisation emails (lead clearance) failed:", err);
      });
    });

    return res.json({
      message: `Authorisation request emails are being sent to ${reportProoferUsers.length} report proofer user(s)`,
      recipients: reportProoferUsers.map((user) => ({
        email: user.email,
        name: `${user.firstName} ${user.lastName}`,
      })),
    });
  } catch (error) {
    console.error("Error sending lead clearance for authorisation:", error);
    res.status(500).json({ message: "Server error" });
  }
});

module.exports = router;
