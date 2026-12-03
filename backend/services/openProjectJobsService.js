const AsbestosRemovalJob = require("../models/AsbestosRemovalJob");
const LeadRemovalJob = require("../models/LeadRemovalJob");
const AsbestosAssessment = require("../models/assessmentTemplates/asbestos/AsbestosAssessment");
const ClientSuppliedJob = require("../models/ClientSuppliedJob");
const MycometerJob = require("../models/MycometerJob");
const AsbestosClearance = require("../models/clearanceTemplates/asbestos/AsbestosClearance");
const LeadClearance = require("../models/clearanceTemplates/lead/LeadClearance");
const { formatDateSydney } = require("../utils/dateUtils");

const CLOSING_PROJECT_STATUSES = new Set(["job complete", "cancelled"]);

const STATUS_LABELS = {
  in_progress: "In Progress",
  "in-progress": "In Progress",
  "in progress": "In Progress",
  "site-works-complete": "Site Works Complete",
  "samples-with-lab": "Samples With Lab",
  "sample-analysis-complete": "Analysis Complete",
  "report-ready-for-review": "Report Ready For Review",
  "Site Work Complete": "Site Work Complete",
  "In Progress": "In Progress",
  "Analysis Complete": "Analysis Complete",
  Completed: "Completed",
  complete: "Complete",
  closed: "Closed",
};

const ASSESSMENT_LABELS = {
  "asbestos-assessment": "Asbestos assessment",
  "residential-asbestos": "Residential asbestos assessment",
  "lead-assessment": "Lead assessment",
};

function isProjectClosingStatus(status) {
  return CLOSING_PROJECT_STATUSES.has(
    String(status || "").trim().toLowerCase()
  );
}

function labelStatus(status) {
  if (!status) return "Open";
  if (STATUS_LABELS[status]) return STATUS_LABELS[status];
  return String(status)
    .split(/[_-\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function detail(...parts) {
  return parts
    .map((part) => (part == null ? "" : String(part).trim()))
    .filter(Boolean)
    .join(" · ");
}

function removalJobTypeLabel(job) {
  switch (job.jobType) {
    case "air_monitoring_and_clearance":
      return "Air Monitoring & Clearance";
    case "air_monitoring":
      return "Air Monitoring";
    case "clearance":
      return "Clearance";
    default: {
      if (job.airMonitoring && job.clearance) return "Air Monitoring & Clearance";
      if (job.airMonitoring) return "Air Monitoring";
      if (job.clearance) return "Clearance";
      return "";
    }
  }
}

function jobEntry(id, category, label, detailText) {
  return {
    id: `${category}-${id}`,
    category,
    label: label || category,
    detail: detailText || "",
  };
}

const CLOSED_REMOVAL_STATUSES = new Set(["completed", "cancelled", "archived"]);
const CLOSED_CLEARANCE_STATUSES = new Set(["complete", "closed"]);

function isOpenAssessment(job) {
  if (job?.deletedAt) return false;
  if (job?.archived === true) {
    const authorised = job.reportAuthorisedBy;
    const notAuthorised = authorised == null || String(authorised).trim() === "";
    return job.status === "report-ready-for-review" && notAuthorised;
  }
  return true;
}

/**
 * Read only the index fields for this project. Hinting the covered index keeps
 * photos, PDFs, samples, and chain-of-custody files from being loaded.
 */
async function findProjectRows(Model, indexName, projectId, fields) {
  const select = fields.join(" ");
  try {
    return await Model.find({ projectId }).select(select).hint(indexName).lean();
  } catch (err) {
    const hintRejected =
      err?.code === 2 ||
      err?.code === 27 ||
      /hint|index not found/i.test(err?.message || "");
    if (!hintRejected) throw err;
    return Model.find({ projectId }).select(select).lean();
  }
}

/**
 * Jobs that are still on an active job list for this project.
 * Removal jobs are open until completed, cancelled, or archived.
 * Assessments and laboratory jobs are open until they are closed off their
 * job list (archived), including assessments reopened for editing.
 * Mycometer jobs are open until status is Completed.
 * Clearances are open until complete or closed.
 */
async function findOpenJobs(projectId) {
  const [
    asbestosRemovalJobs,
    leadRemovalJobs,
    assessments,
    laboratoryJobs,
    mycometerJobs,
    asbestosClearances,
    leadClearances,
  ] = await Promise.all([
    findProjectRows(
      AsbestosRemovalJob,
      "asbestosRemovalJob_open_check",
      projectId,
      ["status", "asbestosRemovalist", "jobType", "airMonitoring", "clearance", "createdAt"]
    ),
    findProjectRows(
      LeadRemovalJob,
      "leadRemovalJob_open_check",
      projectId,
      ["status", "leadAbatementContractor", "jurisdiction", "createdAt"]
    ),
    findProjectRows(
      AsbestosAssessment,
      "asbestosAssessment_open_check",
      projectId,
      ["deletedAt", "archived", "status", "reportAuthorisedBy", "jobType", "assessmentDate", "LAA", "state"]
    ),
    findProjectRows(
      ClientSuppliedJob,
      "clientSuppliedJob_open_check_v2",
      projectId,
      ["archived", "status", "supplyType", "linkedAssessmentId", "jobType", "jobNumber", "sampleReceiptDate"]
    ),
    MycometerJob.find({ projectId, status: "In Progress" })
      .select("scopeOfWorks status createdAt")
      .lean(),
    findProjectRows(
      AsbestosClearance,
      "asbestosClearance_open_check",
      projectId,
      ["status", "deletedAt", "clearanceType", "clearanceDate", "asbestosRemovalist"]
    ),
    findProjectRows(
      LeadClearance,
      "leadClearance_open_check",
      projectId,
      ["status", "clearanceDate", "leadAbatementContractor"]
    ),
  ]);

  const openAsbestosRemoval = asbestosRemovalJobs.filter(
    (job) => !CLOSED_REMOVAL_STATUSES.has(job.status)
  );
  const openLeadRemoval = leadRemovalJobs.filter(
    (job) => !CLOSED_REMOVAL_STATUSES.has(job.status)
  );
  const openAssessments = assessments.filter(isOpenAssessment);
  const openLaboratoryJobs = laboratoryJobs.filter((job) => {
    if (job.archived === true) return false;
    // L&D rows created from an assessment close with that assessment.
    if (job.supplyType === "ld" && job.linkedAssessmentId) return false;
    return true;
  });
  const openAsbestosClearances = asbestosClearances.filter(
    (job) => !job.deletedAt && !CLOSED_CLEARANCE_STATUSES.has(job.status)
  );
  const openLeadClearances = leadClearances.filter(
    (job) => !CLOSED_CLEARANCE_STATUSES.has(job.status)
  );

  const openJobs = [];

  openAsbestosRemoval.forEach((job) => {
    openJobs.push(
      jobEntry(
        job._id,
        "Asbestos removal",
        job.asbestosRemovalist || "Asbestos removal job",
        detail(removalJobTypeLabel(job), formatDateSydney(job.createdAt), labelStatus(job.status))
      )
    );
  });

  openLeadRemoval.forEach((job) => {
    openJobs.push(
      jobEntry(
        job._id,
        "Lead removal",
        job.leadAbatementContractor || "Lead removal job",
        detail(job.jurisdiction, formatDateSydney(job.createdAt), labelStatus(job.status))
      )
    );
  });

  openAssessments.forEach((job) => {
    const statusText =
      job.status === "complete" ? "Complete, not closed" : labelStatus(job.status);
    openJobs.push(
      jobEntry(
        job._id,
        "Assessments",
        ASSESSMENT_LABELS[job.jobType] || "Assessment",
        detail(formatDateSydney(job.assessmentDate), job.LAA, job.state, statusText)
      )
    );
  });

  openLaboratoryJobs.forEach((job) => {
    const supplyLabel = job.supplyType === "ld" ? "L&D supplied" : "Client supplied";
    const statusText =
      job.status === "Completed" ? "Completed, not closed" : labelStatus(job.status);
    openJobs.push(
      jobEntry(
        job._id,
        "Laboratory services",
        `${supplyLabel} ${job.jobType || "samples"}`,
        detail(
          job.jobNumber ? `Job ${job.jobNumber}` : "",
          formatDateSydney(job.sampleReceiptDate),
          statusText
        )
      )
    );
  });

  mycometerJobs.forEach((job) => {
    const scope = (job.scopeOfWorks || []).filter((type) => type && type !== "Air FAI");
    openJobs.push(
      jobEntry(
        job._id,
        "Laboratory services",
        "Mycometer",
        detail(scope.join(", "), formatDateSydney(job.createdAt), labelStatus(job.status))
      )
    );
  });

  openAsbestosClearances.forEach((job) => {
    openJobs.push(
      jobEntry(
        job._id,
        "Asbestos clearances",
        job.clearanceType ? `Asbestos clearance (${job.clearanceType})` : "Asbestos clearance",
        detail(
          formatDateSydney(job.clearanceDate),
          job.asbestosRemovalist,
          labelStatus(job.status)
        )
      )
    );
  });

  openLeadClearances.forEach((job) => {
    openJobs.push(
      jobEntry(
        job._id,
        "Lead clearances",
        "Lead clearance",
        detail(
          formatDateSydney(job.clearanceDate),
          job.leadAbatementContractor,
          labelStatus(job.status)
        )
      )
    );
  });

  return openJobs;
}

module.exports = {
  findOpenJobs,
  isProjectClosingStatus,
};
