import React, { useState, useEffect } from "react";
import {
  Box,
  Typography,
  Container,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Button,
  Chip,
  IconButton,
  Breadcrumbs,
  Link,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Autocomplete,
  TextField,
  InputAdornment,
  MenuItem,
} from "@mui/material";
import {
  ArrowBack as ArrowBackIcon,
  PictureAsPdf as PdfIcon,
  Mail as MailIcon,
  Add as AddIcon,
  Delete as DeleteIcon,
  CheckCircle as CheckCircleIcon,
} from "@mui/icons-material";
import { useNavigate } from "react-router-dom";
import { asbestosAssessmentService, clientSuppliedJobsService, projectService } from "../../services/api";
import {
  formatLabReferenceForDisplay,
  getProjectClientName,
} from "../../utils/formatters";
import { getTodayInSydney, formatDateInSydney } from "../../utils/dateUtils";
import { AdapterDateFns } from "@mui/x-date-pickers/AdapterDateFns";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { DateTimePicker } from "@mui/x-date-pickers/DateTimePicker";
import { format } from "date-fns";
import { generateFibreIDReport } from "../../utils/generateFibreIDReport";
import { useSnackbar } from "../../context/SnackbarContext";
import { useAuth } from "../../context/AuthContext";
import { useUserLists } from "../../context/UserListsContext";
import { hasPermission } from "../../config/permissions";

/** Add business days to a date, skipping weekends. */
const addBusinessDays = (date, businessDays) => {
  const result = new Date(date);
  let added = 0;
  while (added < businessDays) {
    result.setDate(result.getDate() + 1);
    const dayOfWeek = result.getDay();
    if (dayOfWeek !== 0 && dayOfWeek !== 6) added++;
  }
  return result;
};

const LDsuppliedJobs = () => {
  const navigate = useNavigate();
  const { showSnackbar } = useSnackbar();
  const { currentUser } = useAuth();
  const { activeLAAs } = useUserLists();
  const [assessments, setAssessments] = useState([]);
  const [standaloneJobs, setStandaloneJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generatingPDF, setGeneratingPDF] = useState({});
  const [reportViewedAssessmentIds, setReportViewedAssessmentIds] = useState(
    new Set(),
  );
  const [sendingApprovalEmails, setSendingApprovalEmails] = useState({});
  const [authorisingReports, setAuthorisingReports] = useState({});
  const [sendingAuthorisationRequests, setSendingAuthorisationRequests] =
    useState({});
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [projects, setProjects] = useState([]);
  const [selectedProject, setSelectedProject] = useState(null);
  const [sampleReceiptDate, setSampleReceiptDate] = useState("");
  const [turnaroundTime, setTurnaroundTime] = useState("");
  const [analysisDueDate, setAnalysisDueDate] = useState(new Date());
  const [sampledBy, setSampledBy] = useState("");
  const [showCustomTurnaround, setShowCustomTurnaround] = useState(false);
  const [creatingJob, setCreatingJob] = useState(false);
  const [sampleReceiptDateError, setSampleReceiptDateError] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [jobToDelete, setJobToDelete] = useState(null);
  const [reportViewedJobIds, setReportViewedJobIds] = useState(new Set());
  const [closingJobIds, setClosingJobIds] = useState({});

  useEffect(() => {
    fetchAsbestosAssessments();
    fetchStandaloneLDJobs();
  }, []);

  const applySampleCounts = (setter, rows) => {
    const byId = new Map(
      (Array.isArray(rows) ? rows : []).map((row) => [String(row._id), row]),
    );
    setter((prev) =>
      prev.map((row) => {
        const match = byId.get(String(row._id));
        if (!match) return { ...row, sampleCountLoaded: true };
        return {
          ...row,
          sampleCount: match.sampleCount,
          analysedSampleCount:
            typeof match.analysedSampleCount === "number"
              ? match.analysedSampleCount
              : row.analysedSampleCount,
          allSamplesAnalysed:
            typeof match.allSamplesAnalysed === "boolean"
              ? match.allSamplesAnalysed
              : row.allSamplesAnalysed,
          sampleCountLoaded: true,
        };
      }),
    );
  };

  const loadSampleCounts = (ids, request, setter) => {
    if (!ids.length) return;
    request(ids)
      .then((response) => applySampleCounts(setter, response.data))
      .catch((error) => {
        console.error("Error loading sample counts:", error);
        setter((prev) => prev.map((row) => ({ ...row, sampleCountLoaded: true })));
      });
  };

  const fetchStandaloneLDJobs = async () => {
    try {
      const response = await clientSuppliedJobsService.getAll({
        supplyType: "ld",
        summary: 1,
      });
      const data = response.data || [];
      const jobs = Array.isArray(data) ? data : [];
      setStandaloneJobs(jobs);
      loadSampleCounts(
        jobs.map((job) => job._id).filter(Boolean),
        clientSuppliedJobsService.getSampleCounts,
        setStandaloneJobs,
      );
    } catch (error) {
      console.error("Error fetching standalone L&D supplied jobs:", error);
      setStandaloneJobs([]);
    }
  };

  const fetchProjects = async () => {
    try {
      let response;
      let projectsData = [];
      try {
        response = await projectService.getAll({ limit: 1000, status: "all_active" });
        if (response?.data) {
          projectsData = Array.isArray(response.data) ? response.data : response.data?.data || [];
        }
      } catch (e) {
        try {
          response = await projectService.getAssignedToMe({ limit: 1000, status: "all_active" });
          if (response?.data) {
            projectsData = Array.isArray(response.data) ? response.data : response.data?.data || [];
          }
        } catch (e2) {
          response = await projectService.getAll({ limit: 1000 });
          if (response?.data) {
            projectsData = Array.isArray(response.data) ? response.data : response.data?.data || [];
          }
        }
      }
      const sorted = (projectsData || []).sort((a, b) => {
        const aNum = parseInt(a.projectID?.replace(/\D/g, "")) || 0;
        const bNum = parseInt(b.projectID?.replace(/\D/g, "")) || 0;
        return bNum - aNum;
      });
      setProjects(sorted);
    } catch (error) {
      console.error("Error fetching projects:", error);
      setProjects([]);
    }
  };

  // Only show assessments where samples have been confirmed submitted to the lab (samplesReceivedDate set by Submit Samples to Lab modal on AssessmentItems)
  const hasSamplesSubmittedToLab = (assessment) =>
    !!assessment.samplesReceivedDate;

  const isLdSuppliedAssessmentRow = (assessment) => {
    const jt = assessment?.jobType;
    return jt === "asbestos-assessment" || jt === "residential-asbestos";
  };

  const fetchAsbestosAssessments = async () => {
    try {
      setLoading(true);
      // Submitted standard + residential assessments only. Summary omits item photos.
      const response = await asbestosAssessmentService.getAsbestosAssessments({
        summary: 1,
        samplesSubmitted: 1,
        jobType: "ld-supplied",
      });
      const jobs = response.data || [];
      const submittedOnly = (Array.isArray(jobs) ? jobs : [])
        .filter(isLdSuppliedAssessmentRow)
        .filter(hasSamplesSubmittedToLab);
      setAssessments(submittedOnly);
      loadSampleCounts(
        submittedOnly.map((job) => job._id).filter(Boolean),
        asbestosAssessmentService.getSampleCounts,
        setAssessments,
      );
    } catch (error) {
      console.error("Error fetching asbestos assessments:", error);
    } finally {
      setLoading(false);
    }
  };

  const handleViewAssessment = (assessment) => {
    navigate(`/fibre-id/assessment/${assessment._id}/item/1/analysis`);
  };

  const handleViewStandaloneJob = (job) => {
    navigate(`/laboratory-services/ld-supplied/${job._id}/samples`);
  };

  const handleCreateJob = async () => {
    if (!selectedProject) return;
    if (!sampleReceiptDate || sampleReceiptDate.trim() === "") {
      setSampleReceiptDateError(true);
      return;
    }
    if (!turnaroundTime && !showCustomTurnaround) {
      showSnackbar("Please select a turnaround time", "error");
      return;
    }
    if (!sampledBy.trim()) {
      showSnackbar("Please select who sampled the materials", "error");
      return;
    }
    if (showCustomTurnaround && !analysisDueDate) {
      showSnackbar("Please select an analysis due date", "error");
      return;
    }
    try {
      setSampleReceiptDateError(false);
      setCreatingJob(true);
      const jobData = {
        projectId: selectedProject._id,
        jobType: "Fibre ID",
        sampleReceiptDate: sampleReceiptDate.trim(),
        supplyType: "ld",
        sampledBy: sampledBy.trim(),
      };
      const finalTurnaround = showCustomTurnaround ? "custom" : turnaroundTime;
      if (finalTurnaround) jobData.turnaroundTime = finalTurnaround;
      if (analysisDueDate) {
        jobData.analysisDueDate = analysisDueDate.toISOString
          ? analysisDueDate.toISOString()
          : new Date(analysisDueDate).toISOString();
      }
      await clientSuppliedJobsService.create(jobData);
      await fetchStandaloneLDJobs();
      setCreateDialogOpen(false);
      setSelectedProject(null);
      setSampleReceiptDate("");
      setTurnaroundTime("");
      setAnalysisDueDate(new Date());
      setSampledBy("");
      setShowCustomTurnaround(false);
      showSnackbar("L&D supplied job created successfully.", "success");
    } catch (error) {
      console.error("Error creating L&D supplied job:", error);
      const msg =
        error.response?.data?.message ||
        error.response?.data?.error ||
        error.message ||
        "Failed to create job.";
      showSnackbar(msg, "error");
    } finally {
      setCreatingJob(false);
    }
  };

  /** Analysis due text for standalone jobs (e.g. "3d 2h" or "Overdue 1d 0h"). */
  const getAnalysisDueText = (analysisDueDate) => {
    if (!analysisDueDate) return "—";
    const due = new Date(analysisDueDate);
    if (isNaN(due.getTime())) return "—";
    const now = new Date();
    const diffMs = due.getTime() - now.getTime();
    const totalHours = Math.floor(Math.abs(diffMs) / (1000 * 60 * 60));
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    const parts = [];
    if (days > 0) parts.push(`${days}d`);
    parts.push(`${hours}h`);
    const timeStr = parts.join(" ");
    return diffMs < 0 ? `Overdue ${timeStr}` : timeStr;
  };

  // Number of sampled items: unique sample numbers (distinct sampleReference, excluding visually assessed)
  const formatSampleCount = (record) => {
    if (typeof record?.sampleCount === "number") return record.sampleCount;
    if (record?.sampleCountLoaded) return "—";
    return "…";
  };

  // L&D supplied jobs table status only (samples-in-lab | analysis-complete); not the linked assessment workflow status
  const getLabSamplesStatus = (assessment) => {
    if (assessment.labSamplesStatus) return assessment.labSamplesStatus;
    // Backwards compatibility: derive from assessment status
    if (
      assessment.status === "sample-analysis-complete" ||
      assessment.status === "report-ready-for-review" ||
      assessment.status === "complete"
    ) {
      return "analysis-complete";
    }
    return "samples-in-lab";
  };

  const getLabStatusColor = (status) => {
    switch (status) {
      case "samples-in-lab":
        return "primary";
      case "analysis-complete":
        return "success";
      default:
        return "default";
    }
  };

  const getLabStatusLabel = (status, record) => {
    const total = record?.sampleCount;
    const analysed = record?.analysedSampleCount;
    if (
      status !== "analysis-complete" &&
      typeof total === "number" &&
      typeof analysed === "number" &&
      total > 0 &&
      analysed > 0 &&
      analysed < total
    ) {
      return `${analysed} of ${total} analysed`;
    }
    switch (status) {
      case "samples-in-lab":
        return "Samples in lab";
      case "analysis-complete":
        return "Analysis complete";
      default:
        return status || "Unknown";
    }
  };

  // Check if all sampled items in an assessment have been analysed
  const areAllSampledItemsAnalysed = (assessment) => {
    if (!assessment || !assessment.items || assessment.items.length === 0) {
      return false;
    }

    // Get all sample references and count occurrences
    const items = assessment.items;
    const sampleRefCounts = {};
    items.forEach((item) => {
      if (item.sampleReference && item.sampleReference.trim() !== "") {
        const ref = item.sampleReference.trim();
        sampleRefCounts[ref] = (sampleRefCounts[ref] || 0) + 1;
      }
    });

    // Filter to only sampled items
    const sampledItems = items.filter((item) => {
      if (!item.sampleReference || item.sampleReference.trim() === "") {
        return false;
      }
      const isVisuallyAssessed =
        item.asbestosContent === "Visually Assessed as Asbestos" ||
        item.asbestosContent === "Visually Assessed as Non-Asbestos" ||
        item.asbestosContent === "Visually Assessed as Non-asbestos";
      if (isVisuallyAssessed) {
        return false;
      }
      const ref = item.sampleReference.trim();
      return sampleRefCounts[ref] === 1;
    });

    if (sampledItems.length === 0) {
      return false;
    }

    return sampledItems.every(
      (item) => item.analysisData && item.analysisData.isAnalysed === true,
    );
  };

  const handleGeneratePDF = async (assessment, options = {}) => {
    const {
      uploadToAssessment = false,
      skipOpenDownload = false,
      reportApprovedBy: approvedByOverride = null,
      reportIssueDate: issueDateOverride = null,
      quiet = false,
    } = options; // uploadToAssessment saves the authorised PDF onto the assessment.
    try {
      setGeneratingPDF((prev) => ({ ...prev, [assessment._id]: true }));

      // Fetch the full assessment with populated data
      const assessmentResponse =
        await asbestosAssessmentService.getAsbestosAssessmentById(
          assessment._id,
        );
      const fullAssessment = assessmentResponse.data;

      // Get sampled items that have been analysed
      const items = fullAssessment.items || [];

      // Include one item per unique sample reference that is analysed (so referred samples appear once in PDF)
      const seenRefs = new Set();
      const sampledItems = items.filter((item) => {
        if (!item.sampleReference || item.sampleReference.trim() === "") {
          return false;
        }
        const isVisuallyAssessed =
          item.asbestosContent === "Visually Assessed as Asbestos" ||
          item.asbestosContent === "Visually Assessed as Non-Asbestos" ||
          item.asbestosContent === "Visually Assessed as Non-asbestos";
        if (isVisuallyAssessed) {
          return false;
        }
        if (item.analysisData?.isAnalysed !== true) {
          return false;
        }
        const ref = item.sampleReference.trim();
        if (seenRefs.has(ref)) return false;
        seenRefs.add(ref);
        return true;
      });

      if (sampledItems.length === 0) {
        if (!quiet) {
          showSnackbar(
            "No analysed samples found. Ensure all samples are analysed before generating the PDF.",
            "warning",
          );
        }
        return false;
      }

      // Transform items to match the format expected by generateFibreIDReport
      // Lab reference format: {projectID}-Lab{index+1} to match fibre ID report
      const projectID = fullAssessment.projectId?.projectID || "Unknown";
      const sampleItemsForReport = sampledItems.map((item, index) => ({
        itemNumber: item.itemNumber || index + 1,
        sampleReference: item.sampleReference || `Sample ${index + 1}`,
        labReference: `${projectID}-Lab${index + 1}`,
        locationDescription: item.locationDescription || "N/A",
        analysisData: item.analysisData,
      }));

      // Get analyst from assessment level (analyst is set for all samples in the job)
      // Fall back to item level if assessment analyst is not set
      let analyst = "Unknown Analyst";

      // First, try to get analyst from assessment level
      if (fullAssessment.analyst) {
        if (
          typeof fullAssessment.analyst === "object" &&
          fullAssessment.analyst.firstName
        ) {
          analyst = `${fullAssessment.analyst.firstName} ${fullAssessment.analyst.lastName}`;
          console.log(
            "PDF Generation - Analyst from assessment level:",
            analyst,
          );
        } else if (typeof fullAssessment.analyst === "string") {
          // If it's just an ID, we can't use it directly
          console.log(
            "PDF Generation - Assessment analyst is string ID, trying fallback",
          );
        }
      }

      // Fallback: try to get from first analysed item
      if (analyst === "Unknown Analyst") {
        const itemWithAnalyst = fullAssessment.items?.find((item) => {
          return item.analysedBy && item.analysisData?.isAnalysed === true;
        });

        if (itemWithAnalyst?.analysedBy) {
          if (
            typeof itemWithAnalyst.analysedBy === "object" &&
            itemWithAnalyst.analysedBy.firstName
          ) {
            analyst = `${itemWithAnalyst.analysedBy.firstName} ${itemWithAnalyst.analysedBy.lastName}`;
            console.log("PDF Generation - Analyst from item level:", analyst);
          }
        }
      }

      console.log("PDF Generation - Final analyst:", analyst);

      // Create an assessment-like object for the report generator
      const assessmentForReport = {
        _id: fullAssessment._id,
        projectId: fullAssessment.projectId,
        status: fullAssessment.status,
        assessmentDate: fullAssessment.assessmentDate,
        samplesReceivedDate: fullAssessment.samplesReceivedDate,
        revision: fullAssessment.revision || 0,
        LAA: fullAssessment.LAA, // Include LAA for "Sampled by" field
        assessorId: fullAssessment.assessorId, // Include assessorId as fallback
        fibreIdReportReference: fullAssessment.fibreIdReportReference || null,
      };

      // Always request PDF data and download (avoids blank page when opening data URL in new tab)
      const pdfDataUrl = await generateFibreIDReport({
        assessment: assessmentForReport,
        sampleItems: sampleItemsForReport,
        analyst: analyst,
        openInNewTab: false,
        returnPdfData: true,
        reportApprovedBy:
          approvedByOverride || fullAssessment.reportApprovedBy || null,
        reportIssueDate:
          issueDateOverride || fullAssessment.reportIssueDate || null,
      });

      // Save to assessment only when authorising, so only authorised reports attach to the asbestos assessment PDF
      if (uploadToAssessment) {
        const base64Data =
          pdfDataUrl && pdfDataUrl.includes(",")
            ? pdfDataUrl.split(",")[1]
            : null;
        if (!base64Data) {
          if (!quiet) {
            showSnackbar(
              "Failed to save the Fibre ID report on the assessment.",
              "error",
            );
          }
          return false;
        }
        await asbestosAssessmentService.uploadFibreAnalysisReport(
          assessment._id,
          {
            reportData: base64Data,
          },
        );
      }

      // Open PDF in new tab unless skipOpenDownload (e.g. when approving – we still upload to assessment but don't open/download)
      if (pdfDataUrl && !skipOpenDownload) {
        const base64 = pdfDataUrl.includes(",")
          ? pdfDataUrl.split(",")[1]
          : pdfDataUrl;
        if (base64) {
          const binary = atob(base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++)
            bytes[i] = binary.charCodeAt(i);
          const blob = new Blob([bytes], { type: "application/pdf" });
          const blobUrl = URL.createObjectURL(blob);
          window.open(blobUrl, "_blank");
          setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        } else {
          window.open(pdfDataUrl, "_blank");
        }
      } else if (!pdfDataUrl) {
        if (!quiet) {
          showSnackbar(
            "PDF could not be generated (e.g. logo failed to load).",
            "error",
          );
        }
        return false;
      }
      setReportViewedAssessmentIds((prev) => new Set(prev).add(assessment._id));
      if (pdfDataUrl) {
        try {
          await asbestosAssessmentService.recordReportViewed(assessment._id);
        } catch (e) {
          console.warn("Failed to persist report viewed:", e);
        }
      }
      return true;
    } catch (error) {
      console.error("Error generating PDF:", error);
      if (!quiet) {
        showSnackbar(
          uploadToAssessment
            ? "The Fibre ID report was not saved on the assessment."
            : "Failed to generate report.",
          "error",
        );
      }
      return false;
    } finally {
      setGeneratingPDF((prev) => ({ ...prev, [assessment._id]: false }));
    }
  };

  const handleSendForApproval = async (assessment) => {
    try {
      setSendingApprovalEmails((prev) => ({ ...prev, [assessment._id]: true }));

      // For now, just show a message - you may need to implement the backend endpoint
      showSnackbar(
        "Approval request functionality will be implemented soon.",
        "info",
      );
    } catch (error) {
      console.error("Error sending approval request emails:", error);
      showSnackbar(
        "Failed to send approval request emails. Please try again.",
        "error",
      );
    } finally {
      setSendingApprovalEmails((prev) => ({
        ...prev,
        [assessment._id]: false,
      }));
    }
  };

  const handleAuthoriseReport = async (assessment) => {
    try {
      setAuthorisingReports((prev) => ({ ...prev, [assessment._id]: true }));

      const now = new Date().toISOString();
      const approver =
        currentUser?.firstName && currentUser?.lastName
          ? `${currentUser.firstName} ${currentUser.lastName}`
          : currentUser?.name || currentUser?.email || "Unknown";

      // Approve the Fibre ID report and attach its PDF. Do not spread the L&D list
      // row: it has no assessment date, and forcing status to report-ready-for-review
      // was reopening assessments that were already authorised/complete.
      const detailResponse =
        await asbestosAssessmentService.getAsbestosAssessmentById(
          assessment._id,
          {
            omitPhotoData: "1",
            omitPlanFiles: "1",
            omitFibreReport: "1",
            omitItems: "1",
          },
        );
      const fullAssessment = detailResponse.data || {};
      const issueDate = fullAssessment.reportIssueDate || now;
      // Save the authorised PDF onto the assessment before recording sign-off,
      // so approval never exists without the analysis report.
      const attached = await handleGeneratePDF(assessment, {
        uploadToAssessment: true,
        reportApprovedBy: approver,
        reportIssueDate: issueDate,
      });
      if (!attached) return;

      // Lab authorisation does not finish the assessment report. The assessor
      // finalises report content after these results are attached.
      const markAnalysisComplete = [
        "in-progress",
        "site-works-complete",
        "samples-with-lab",
      ].includes(fullAssessment.status);
      await asbestosAssessmentService.updateAsbestosAssessment(assessment._id, {
        projectId: fullAssessment.projectId?._id || fullAssessment.projectId,
        assessmentDate: fullAssessment.assessmentDate,
        reportApprovedBy: approver,
        reportIssueDate: issueDate,
        labSamplesStatus: "analysis-complete",
        ...(markAnalysisComplete ? { status: "sample-analysis-complete" } : {}),
      });

      showSnackbar(
        "Fibre ID report approved and attached. The assessment report can now be finalised.",
        "success",
      );

      await fetchAsbestosAssessments();
    } catch (error) {
      console.error("Error approving Fibre ID report:", error);
      showSnackbar("Failed to approve report. Please try again.", "error");
    } finally {
      setAuthorisingReports((prev) => ({ ...prev, [assessment._id]: false }));
    }
  };

  const handleSendForAuthorisation = async (assessment) => {
    try {
      setSendingAuthorisationRequests((prev) => ({
        ...prev,
        [assessment._id]: true,
      }));

      const response = await asbestosAssessmentService.sendForAuthorisation(
        assessment._id,
      );

      showSnackbar(
        response.data?.message ||
          `Authorisation request emails sent successfully to ${
            response.data?.recipients?.length || 0
          } lab signatory user(s)`,
        "success",
      );
      setAssessments((prev) =>
        prev.map((a) =>
          a._id === assessment._id
            ? { ...a, authorisationRequestedBy: currentUser?._id ?? true }
            : a,
        ),
      );
    } catch (error) {
      console.error("Error sending authorisation request emails:", error);
      showSnackbar(
        error.response?.data?.message ||
          "Failed to send authorisation request emails. Please try again.",
        "error",
      );
    } finally {
      setSendingAuthorisationRequests((prev) => ({
        ...prev,
        [assessment._id]: false,
      }));
    }
  };

  const areAllSamplesAnalysed = (job) => {
    if (typeof job?.allSamplesAnalysed === "boolean") {
      return job.allSamplesAnalysed;
    }
    if (!job || !job.samples || job.samples.length === 0) return false;
    return job.samples.every(
      (sample) =>
        sample.analysisData &&
        sample.analysisData.isAnalysed === true &&
        sample.analysedAt,
    );
  };

  const handleGeneratePDFForJob = async (job) => {
    try {
      setGeneratingPDF((prev) => ({ ...prev, [job._id]: true }));
      const jobResponse = await clientSuppliedJobsService.getById(job._id);
      const fullJob = jobResponse.data;
      const sampleItems = fullJob.samples || [];
      let analyst = "Unknown Analyst";
      const analysedSample = sampleItems.find((s) => s.analysedBy);
      if (analysedSample?.analysedBy) {
        if (typeof analysedSample.analysedBy === "object" && analysedSample.analysedBy.firstName) {
          analyst = `${analysedSample.analysedBy.firstName} ${analysedSample.analysedBy.lastName}`;
        } else if (typeof analysedSample.analysedBy === "string") {
          analyst = analysedSample.analysedBy;
        }
      } else if (fullJob.analyst) analyst = fullJob.analyst;
      const sampleItemsForReport = sampleItems
        .filter((item) => item.analysisData && item.analysisData.isAnalysed === true)
        .map((item, index) => ({
          itemNumber: index + 1,
          // clientReference holds the L&D sample reference on standalone jobs.
          sampleReference: item.clientReference || `Sample ${index + 1}`,
          labReference:
            formatLabReferenceForDisplay(item.labReference) ||
            `Sample ${index + 1}`,
          locationDescription:
            item.analysisData?.sampleDescription || item.sampleDescription || "N/A",
          analysisData: item.analysisData,
        }));
      const assessmentForReport = {
        _id: fullJob._id,
        projectId: fullJob.projectId,
        jobType: fullJob.jobType,
        supplyType: fullJob.supplyType || "ld",
        status: fullJob.status,
        analysisDate: fullJob.analysisDate,
        sampleReceiptDate: fullJob.sampleReceiptDate,
        LAA: fullJob.sampledBy || null,
        revision: fullJob.revision || 0,
        reportReference: fullJob.reportReference || null,
      };
      await generateFibreIDReport({
        assessment: assessmentForReport,
        sampleItems: sampleItemsForReport,
        analyst: analyst || "Unknown Analyst",
        openInNewTab: !fullJob.reportApprovedBy,
        returnPdfData: false,
        reportApprovedBy: fullJob.reportApprovedBy || null,
        reportIssueDate: fullJob.reportIssueDate || null,
      });
      setReportViewedJobIds((prev) => new Set(prev).add(job._id));
      try {
        await clientSuppliedJobsService.update(job._id, {
          reportViewedAt: new Date().toISOString(),
        });
      } catch (e) {
        console.warn("Failed to persist report viewed:", e);
      }
    } catch (error) {
      console.error("Error generating PDF:", error);
      showSnackbar("Failed to generate report.", "error");
    } finally {
      setGeneratingPDF((prev) => ({ ...prev, [job._id]: false }));
    }
  };

  const handleAuthoriseReportForJob = async (job) => {
    try {
      setAuthorisingReports((prev) => ({ ...prev, [job._id]: true }));
      await clientSuppliedJobsService.authorise(job._id);
      await fetchStandaloneLDJobs();
      try {
        await handleGeneratePDFForJob(job);
        showSnackbar("Report authorised and downloaded successfully.", "success");
      } catch (reportError) {
        console.error("Error generating authorised report:", reportError);
        showSnackbar("Report authorised but failed to generate download.", "warning");
      }
    } catch (error) {
      console.error("Error authorising report:", error);
      showSnackbar("Failed to authorise report. Please try again.", "error");
    } finally {
      setAuthorisingReports((prev) => ({ ...prev, [job._id]: false }));
    }
  };

  const handleSendForAuthorisationForJob = async (job) => {
    try {
      setSendingAuthorisationRequests((prev) => ({ ...prev, [job._id]: true }));
      await clientSuppliedJobsService.sendForAuthorisation(job._id);
      showSnackbar(
        "Authorisation request emails sent successfully to lab signatory user(s).",
        "success",
      );
      setStandaloneJobs((prev) =>
        prev.map((j) =>
          j._id === job._id
            ? { ...j, authorisationRequestedBy: currentUser?._id ?? true }
            : j,
        ),
      );
    } catch (error) {
      console.error("Error sending authorisation request emails:", error);
      showSnackbar(
        error.response?.data?.message || "Failed to send authorisation request emails. Please try again.",
        "error",
      );
    } finally {
      setSendingAuthorisationRequests((prev) => ({ ...prev, [job._id]: false }));
    }
  };

  const handleDeleteJob = (jobId) => {
    setJobToDelete(jobId);
    setDeleteDialogOpen(true);
  };

  const confirmDeleteJob = async () => {
    if (!jobToDelete) return;
    try {
      await clientSuppliedJobsService.delete(jobToDelete);
      await fetchStandaloneLDJobs();
      setDeleteDialogOpen(false);
      setJobToDelete(null);
      showSnackbar("Job deleted successfully.", "success");
    } catch (error) {
      console.error("Error deleting job:", error);
      showSnackbar(error.response?.data?.message || "Failed to delete job.", "error");
    }
  };

  const cancelDeleteJob = () => {
    setDeleteDialogOpen(false);
    setJobToDelete(null);
  };

  const handleCloseJob = async (job) => {
    if (!job?._id) return;
    try {
      setClosingJobIds((prev) => ({ ...prev, [job._id]: true }));
      await clientSuppliedJobsService.archive(job._id);
      await fetchStandaloneLDJobs();
      showSnackbar("Job closed and removed from list.", "success");
    } catch (error) {
      console.error("Error closing job:", error);
      showSnackbar(error.response?.data?.message || "Failed to close job.", "error");
    } finally {
      setClosingJobIds((prev) => ({ ...prev, [job._id]: false }));
    }
  };

  const getAnalysisDueTime = (assessment) => {
    let dueDate;

    // Use analysisDueDate if available (should always be set for new submissions)
    if (assessment.analysisDueDate) {
      dueDate = new Date(assessment.analysisDueDate);
    } else if (assessment.samplesReceivedDate && assessment.turnaroundTime) {
      // Fallback: Calculate from samplesReceivedDate and turnaroundTime for older records
      const receivedDate = new Date(assessment.samplesReceivedDate);
      dueDate = new Date(receivedDate);

      if (assessment.turnaroundTime === "3 day") {
        dueDate.setDate(receivedDate.getDate() + 3);
      } else if (assessment.turnaroundTime === "24 hours") {
        dueDate.setHours(receivedDate.getHours() + 24);
      } else {
        // For custom or unknown, default to 3 days
        dueDate.setDate(receivedDate.getDate() + 3);
      }
    } else {
      // Last resort: if we have samplesReceivedDate, assume 3 days
      if (assessment.samplesReceivedDate) {
        const receivedDate = new Date(assessment.samplesReceivedDate);
        dueDate = new Date(receivedDate);
        dueDate.setDate(receivedDate.getDate() + 3);
      } else {
        console.warn(
          "Analysis due date missing for assessment:",
          assessment._id,
        );
        return "Date unavailable";
      }
    }

    const now = new Date();
    const diffTime = dueDate.getTime() - now.getTime();

    if (diffTime < 0) {
      // Overdue
      const daysOverdue = Math.floor(
        Math.abs(diffTime) / (1000 * 60 * 60 * 24),
      );
      const hoursOverdue = Math.floor(
        (Math.abs(diffTime) % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60),
      );
      const daysText = daysOverdue === 1 ? "day" : "days";
      const hoursText = hoursOverdue === 1 ? "hour" : "hours";
      return `Overdue: ${daysOverdue} ${daysText} ${hoursOverdue} ${hoursText}`;
    }

    const days = Math.floor(diffTime / (1000 * 60 * 60 * 24));
    const hours = Math.floor(
      (diffTime % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60),
    );

    if (days === 0 && hours === 0) {
      const minutes = Math.floor((diffTime % (1000 * 60 * 60)) / (1000 * 60));
      if (minutes > 0) {
        const minutesText = minutes === 1 ? "minute" : "minutes";
        return `${minutes} ${minutesText}`;
      }
      return "Due now";
    }

    const daysText = days === 1 ? "day" : "days";
    const hoursText = hours === 1 ? "hour" : "hours";

    if (days === 0) {
      return `${hours} ${hoursText}`;
    }
    if (hours === 0) {
      return `${days} ${daysText}`;
    }

    return `${days} ${daysText} ${hours} ${hoursText}`;
  };

  const getAnalysisDueColor = (assessment) => {
    let dueDate;

    // Use analysisDueDate if available (should always be set for new submissions)
    if (assessment.analysisDueDate) {
      dueDate = new Date(assessment.analysisDueDate);
    } else if (assessment.samplesReceivedDate && assessment.turnaroundTime) {
      // Fallback: Calculate from samplesReceivedDate and turnaroundTime for older records
      const receivedDate = new Date(assessment.samplesReceivedDate);
      dueDate = new Date(receivedDate);

      if (assessment.turnaroundTime === "3 day") {
        dueDate.setDate(receivedDate.getDate() + 3);
      } else if (assessment.turnaroundTime === "24 hours") {
        dueDate.setHours(receivedDate.getHours() + 24);
      } else {
        // For custom or unknown, default to 3 days
        dueDate.setDate(receivedDate.getDate() + 3);
      }
    } else if (assessment.samplesReceivedDate) {
      // Last resort: if we have samplesReceivedDate, assume 3 days
      const receivedDate = new Date(assessment.samplesReceivedDate);
      dueDate = new Date(receivedDate);
      dueDate.setDate(receivedDate.getDate() + 3);
    } else {
      return "text.secondary"; // Fallback color if no date available
    }

    const now = new Date();
    const diffTime = dueDate.getTime() - now.getTime();

    if (diffTime < 0) {
      return "error.main"; // Overdue - red
    }

    return "success.main"; // Not overdue - green (same as ClientSuppliedJobs)
  };

  const projectIdNumber = (record) =>
    parseInt(String(record?.projectId?.projectID || "").replace(/\D/g, ""), 10) || 0;

  const sortedRows = [
    ...assessments.map((row) => ({ kind: "assessment", row })),
    ...standaloneJobs.map((row) => ({ kind: "job", row })),
  ].sort((a, b) => projectIdNumber(b.row) - projectIdNumber(a.row));

  return (
    <Container maxWidth="xl">
      <Box sx={{ mt: 4, mb: 4 }}>
        <Box sx={{ mb: 3 }}>
          <Box
            sx={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              mb: 2,
            }}
          >
            <Typography variant="h4" component="h1" gutterBottom>
              L&D Supplied Jobs
            </Typography>
            <Button
              variant="contained"
              color="primary"
              startIcon={<AddIcon />}
              onClick={() => {
                setCreateDialogOpen(true);
                if (projects.length === 0) fetchProjects();
              }}
              sx={{ minWidth: "200px" }}
            >
              Add New Job
            </Button>
          </Box>
          <Breadcrumbs>
            <Link
              component="button"
              variant="body1"
              onClick={() => navigate("/laboratory-services")}
              sx={{ display: "flex", alignItems: "center", cursor: "pointer" }}
            >
              <ArrowBackIcon sx={{ mr: 1 }} />
              Laboratory Services
            </Link>
          </Breadcrumbs>
        </Box>

        <Typography
          variant="body2"
          sx={{
            color: "text.secondary",
            fontStyle: "italic",
            mb: 2,
          }}
        >
          Jobs linked to asbestos assessments appear (<b>in bold</b>) here once samples are
          submitted to the lab. <br></br> 
          You can also create standalone L&D supplied jobs (no asbestos/residential assessment link) via Add New Job.
        </Typography>

        {/* Assessments Table */}
        <Paper sx={{ width: "100%", overflow: "hidden" }}>
          <TableContainer>
            <Table
              stickyHeader
              sx={{
                "& .MuiTableCell-root": {
                  padding: "11px 8px",
                },
              }}
            >
              <TableHead>
                <TableRow sx={{ background: "linear-gradient(to right, #045E1F, #96CC78) !important", color: "white", "&:hover": { backgroundColor: "transparent" } }}>
                  <TableCell sx={{ fontWeight: "bold", maxWidth: "80px", color: "inherit" }}>
                    Project ID
                  </TableCell>
                  <TableCell sx={{ fontWeight: "bold", minWidth: "160px", color: "inherit" }}>
                    Project Name
                  </TableCell>
                  <TableCell sx={{ fontWeight: "bold", maxWidth: "105px", color: "inherit" }}>
                    Sample Receipt Date
                  </TableCell>
                  <TableCell sx={{ fontWeight: "bold", maxWidth: "70px", color: "inherit" }}>
                    No. of Samples
                  </TableCell>
                  <TableCell sx={{ fontWeight: "bold", maxWidth: "70px", color: "inherit" }}>
                    Status
                  </TableCell>
                  <TableCell sx={{ fontWeight: "bold", Width: "110px", color: "inherit" }}>
                    Analysis Due
                  </TableCell>
                  <TableCell
                    sx={{
                      fontWeight: "bold",
                      width: "1%",
                      minWidth: "300px",
                      whiteSpace: "nowrap",
                      color: "inherit",
                    }}
                  >
                    Actions
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={7} align="center">
                      Loading assessments...
                    </TableCell>
                  </TableRow>
                ) : assessments.length === 0 && standaloneJobs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} align="center">
                      No L&D supplied jobs. Create a standalone job with Add New Job, or submit samples from an asbestos assessment.
                    </TableCell>
                  </TableRow>
                ) : (
                  <>
                  {sortedRows.map((entry) => entry.kind === "assessment" ? (() => {
                    const assessment = entry.row;
                    const sampleCount = formatSampleCount(assessment);
                    const labStatus = getLabSamplesStatus(assessment);
                    const isAnalysisComplete = labStatus === "analysis-complete";
                    const labProgressPartial =
                      !isAnalysisComplete &&
                      typeof assessment.sampleCount === "number" &&
                      typeof assessment.analysedSampleCount === "number" &&
                      assessment.analysedSampleCount > 0 &&
                      assessment.analysedSampleCount < assessment.sampleCount;
                    const projectClientName = getProjectClientName(
                      assessment.projectId,
                    );
                    return (
                      <TableRow
                        key={assessment._id}
                        hover
                        onClick={() => handleViewAssessment(assessment)}
                        sx={{
                          cursor: "pointer",
                          "& .MuiTypography-root": { fontWeight: "bold" },
                          "& .MuiChip-label": { fontWeight: "bold" },
                        }}
                      >
                        <TableCell>
                          <Typography
                            variant="body2"
                            sx={{ fontWeight: "bold" }}
                          >
                            {assessment.projectId?.projectID || "N/A"}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2" sx={{ fontWeight: "bold" }}>
                            {assessment.projectId?.name || "Unnamed Project"}
                            {projectClientName && (
                              <Typography
                                variant="caption"
                                color="text.secondary"
                                component="span"
                                display="block"
                                sx={{ fontWeight: 400 }}
                              >
                                Client: {projectClientName}
                              </Typography>
                            )}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2" sx={{ fontWeight: "bold" }}>
                            {assessment.samplesReceivedDate
                              ? formatDateInSydney(
                                  assessment.samplesReceivedDate,
                                )
                              : "—"}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography
                            variant="body2"
                            maxWidth="70px"
                            sx={{ fontWeight: "bold" }}
                          >
                            {sampleCount}
                          </Typography>
                        </TableCell>
<TableCell>
                        <Chip
                            label={getLabStatusLabel(labStatus, assessment)}
                            color={labProgressPartial ? "warning" : getLabStatusColor(labStatus)}
                            size="small"
                            sx={{ "& .MuiChip-label": { fontWeight: "bold" } }}
                          />
                        </TableCell>
                        <TableCell sx={{ maxWidth: "100px" }}>
                          <Typography
                            fontSize="0.8rem"                            
                            sx={{
                              color: isAnalysisComplete
                                ? "text.secondary"
                                : getAnalysisDueColor(assessment),
                            }}
                          >
                            {isAnalysisComplete ? "-" : getAnalysisDueTime(assessment)}
                          </Typography>
                        </TableCell>
                        <TableCell
                          onClick={(e) => e.stopPropagation()}
                          sx={{ width: "1%", minWidth: "300px" }}
                        >
                          <Box
                            sx={{
                              display: "flex",
                              gap: 1,
                              flexWrap: "wrap",
                              alignItems: "flex-start",
                            }}
                          >
                            <Box
                              sx={{
                                display: "flex",
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 1,
                                flexWrap: "wrap",
                              }}
                            >
                              <Box
                                sx={{
                                  display: "flex",
                                  flexDirection: "column",
                                  alignItems: "flex-start",
                                }}
                              >
                                <Button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleGeneratePDF(assessment);
                                  }}
                                  color="secondary"
                                  size="small"
                                  startIcon={<PdfIcon />}
                                  disabled={
                                    generatingPDF[assessment._id] ||
                                    labStatus !== "analysis-complete"
                                  }
                                >
                                  {generatingPDF[assessment._id]
                                    ? "..."
                                    : "PDF"}
                                </Button>
                                {!assessment.reportApprovedBy &&
                                  labStatus === "analysis-complete" && (
                                    <Typography
                                      variant="caption"
                                      sx={{
                                        color: "error.main",
                                        fontSize: "0.7rem",
                                        mt: 0.5,
                                        ml: 0.5,
                                      }}
                                    >
                                      Not approved
                                    </Typography>
                                  )}
                              </Box>
                              {assessment.reportApprovedBy && (
                                <Typography
                                  variant="caption"
                                  sx={{
                                    color: "success.main",
                                    fontStyle: "italic",
                                    fontSize: "0.7rem",
                                    mt: 0.5,
                                    ml: 0.5,
                                  }}
                                >
                                  Approved
                                </Typography>
                              )}
                            </Box>
                            {(() => {
                              const conditions = {
                                fibreIdNotApproved: !assessment.reportApprovedBy,
                                reportViewed:
                                  reportViewedAssessmentIds.has(assessment._id) ||
                                  !!assessment.reportViewedAt,
                                alreadySentForAuthorisation: !!assessment.authorisationRequestedBy,
                                labComplete: labStatus === "analysis-complete",
                                hasEditPermission: hasPermission(
                                  currentUser,
                                  "asbestos.edit",
                                ),
                                isLabSignatory: Boolean(
                                  currentUser?.labSignatory,
                                ),
                              };
                              const canAuthorise = conditions.isLabSignatory;
                              // Fibre ID sign-off is separate from assessment authorisation.
                              // Authorising also stores the analysis PDF on the assessment.
                              const baseVisibleAuthorise =
                                conditions.reportViewed &&
                                conditions.labComplete &&
                                conditions.fibreIdNotApproved;
                              const visibility = {
                                showAuthorise:
                                  baseVisibleAuthorise &&
                                  canAuthorise,
                                showSend:
                                  baseVisibleAuthorise &&
                                  conditions.fibreIdNotApproved &&
                                  !canAuthorise &&
                                  conditions.hasEditPermission,
                              };
                              return (
                                <>
                                  {visibility.showAuthorise && (
                                    <Button
                                      variant="contained"
                                      size="small"
                                      color="success"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleAuthoriseReport(assessment);
                                      }}
                                      disabled={
                                        authorisingReports[assessment._id] ||
                                        generatingPDF[assessment._id]
                                      }
                                      sx={{
                                        backgroundColor: "#4caf50",
                                        color: "white",
                                        "&:hover": {
                                          backgroundColor: "#45a049",
                                        },
                                      }}
                                    >
                                      {authorisingReports[assessment._id]
                                        ? "Authorising..."
                                        : "Authorise Report"}
                                    </Button>
                                  )}
                                  {visibility.showSend && (
                                    <Button
                                      variant="outlined"
                                      size="small"
                                      color={conditions.alreadySentForAuthorisation ? "inherit" : "primary"}
                                      startIcon={<MailIcon />}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleSendForAuthorisation(assessment);
                                      }}
                                      disabled={
                                        sendingAuthorisationRequests[
                                          assessment._id
                                        ]
                                      }
                                      sx={
                                        conditions.alreadySentForAuthorisation
                                          ? { color: "text.secondary", borderColor: "action.disabled" }
                                          : undefined
                                      }
                                    >
                                      {sendingAuthorisationRequests[
                                        assessment._id
                                      ]
                                        ? "Sending..."
                                        : conditions.alreadySentForAuthorisation
                                          ? "Re-send for Authorisation"
                                          : "Send for Authorisation"}
                                    </Button>
                                  )}
                                </>
                              );
                            })()}
                          </Box>
                        </TableCell>
                      </TableRow>
                    );
                  })() : (() => {
                    const job = entry.row;
                    const projectClientName = getProjectClientName(job.projectId);
                    const normalizedStatus = (job.status || "")
                      .trim()
                      .toLowerCase();
                    const isAnalysisComplete =
                      normalizedStatus === "analysis complete" ||
                      normalizedStatus === "analysis-complete";
                    return (
                    <TableRow
                      key={`job-${job._id}`}
                      hover
                      onClick={() => handleViewStandaloneJob(job)}
                      sx={{ cursor: "pointer" }}
                    >
                      <TableCell>
                        <Typography variant="body2" sx={{ fontWeight: "medium" }}>
                          {job.projectId?.projectID || "N/A"}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2">
                          {job.projectId?.name || "Unnamed Project"}
                          {projectClientName && (
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              component="span"
                              display="block"
                            >
                              Client: {projectClientName}
                            </Typography>
                          )}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2">
                          {job.sampleReceiptDate
                            ? new Date(job.sampleReceiptDate).toLocaleDateString("en-GB", {
                                day: "2-digit",
                                month: "2-digit",
                                year: "numeric",
                              })
                            : "—"}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" sx={{ fontWeight: "medium" }}>
                          {formatSampleCount(job)}
                        </Typography>
                      </TableCell>
                      <TableCell sx={{ maxWidth: "120px" }}>
                        <Chip
                          label={job.status || "In Progress"}
                          color={
                            job.status === "Completed"
                              ? "success"
                              : job.status === "Analysis Complete"
                                ? "warning"
                                : "info"
                          }
                          size="small"
                        />
                      </TableCell>
                      <TableCell sx={{ maxWidth: "100px" }}>
                        <Typography
                          variant="body2"
                          fontWeight="bold"
                          sx={{
                            color: isAnalysisComplete || !job.analysisDueDate
                              ? "text.secondary"
                              : new Date(job.analysisDueDate) < new Date()
                                ? "error.main"
                                : "success.main",
                          }}
                        >
                          {isAnalysisComplete
                            ? "-"
                            : getAnalysisDueText(job.analysisDueDate)}
                        </Typography>
                      </TableCell>
                      <TableCell
                        onClick={(e) => e.stopPropagation()}
                        sx={{ width: "1%", minWidth: "300px" }}
                      >
                        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "flex-start" }}>
                          <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
                            <Button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleGeneratePDFForJob(job);
                              }}
                              color="secondary"
                              size="small"
                              startIcon={<PdfIcon />}
                              disabled={
                                generatingPDF[job._id] ||
                                (job.sampleCount ?? job.samples?.length ?? 0) === 0 ||
                                !areAllSamplesAnalysed(job)
                              }
                            >
                              {generatingPDF[job._id] ? "..." : "PDF"}
                            </Button>
                            {!job.reportApprovedBy && job.status === "Analysis Complete" && (
                              <Typography
                                variant="caption"
                                sx={{ color: "error.main", fontSize: "0.7rem", mt: 0.5, ml: 0.5 }}
                              >
                                Not approved
                              </Typography>
                            )}
                            {job.reportApprovedBy && (
                              <Typography
                                variant="caption"
                                sx={{ color: "success.main", fontStyle: "italic", fontSize: "0.7rem", mt: 0.5, ml: 0.5 }}
                              >
                                Approved
                              </Typography>
                            )}
                          </Box>
                          {(() => {
                            const conditions = {
                              notApproved: !job.reportApprovedBy,
                              reportViewed:
                                reportViewedJobIds.has(job._id) || !!job.reportViewedAt,
                              alreadySentForAuthorisation: !!job.authorisationRequestedBy,
                              hasEditPermission: hasPermission(currentUser, "clientSup.edit"),
                              isLabSignatory: Boolean(currentUser?.labSignatory),
                            };
                            const baseVisible = conditions.notApproved && conditions.reportViewed;
                            const visibility = {
                              showAuthorise: baseVisible && conditions.isLabSignatory && conditions.hasEditPermission,
                              showSend: baseVisible && !conditions.isLabSignatory && conditions.hasEditPermission,
                            };
                            return (
                              <>
                                {visibility.showAuthorise && (
                                  <Button
                                    variant="contained"
                                    size="small"
                                    color="success"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleAuthoriseReportForJob(job);
                                    }}
                                    disabled={authorisingReports[job._id] || generatingPDF[job._id]}
                                    sx={{
                                      backgroundColor: "#4caf50",
                                      color: "white",
                                      "&:hover": { backgroundColor: "#45a049" },
                                    }}
                                  >
                                    {authorisingReports[job._id] ? "Authorising..." : "Authorise Report"}
                                  </Button>
                                )}
                                {visibility.showSend && (
                                    <Button
                                      variant="outlined"
                                      size="small"
                                      color={conditions.alreadySentForAuthorisation ? "inherit" : "primary"}
                                      startIcon={<MailIcon />}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleSendForAuthorisationForJob(job);
                                      }}
                                      disabled={sendingAuthorisationRequests[job._id]}
                                      sx={
                                        conditions.alreadySentForAuthorisation
                                          ? { color: "text.secondary", borderColor: "action.disabled" }
                                          : undefined
                                      }
                                    >
                                      {sendingAuthorisationRequests[job._id]
                                        ? "Sending..."
                                        : conditions.alreadySentForAuthorisation
                                          ? "Re-send for Authorisation"
                                          : "Send for Authorisation"}
                                    </Button>
                                  )}
                                </>
                              );
                            })()}
                          {job.reportApprovedBy && hasPermission(currentUser, "clientSup.edit") && (
                            <Button
                              variant="outlined"
                              size="small"
                              color="primary"
                              startIcon={<CheckCircleIcon />}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleCloseJob(job);
                              }}
                              disabled={closingJobIds[job._id]}
                              sx={{ textTransform: "none" }}
                              title="Remove job from this list (archive)"
                            >
                              {closingJobIds[job._id] ? "Closing..." : "Close Job"}
                            </Button>
                          )}
                          {hasPermission(currentUser, "clientSup.delete") && (
                            <IconButton
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteJob(job._id);
                              }}
                              color="error"
                              size="small"
                              title="Delete Job"
                            >
                              <DeleteIcon />
                            </IconButton>
                          )}
                        </Box>
                      </TableCell>
                    </TableRow>
                    );
                  })())}
                  </>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Paper>

        {/* Delete Confirmation Dialog */}
        <Dialog
          open={deleteDialogOpen}
          onClose={cancelDeleteJob}
          maxWidth="sm"
          fullWidth
          PaperProps={{
            sx: {
              borderRadius: 3,
              boxShadow: "0 20px 60px rgba(0, 0, 0, 0.15)",
            },
          }}
        >
          <DialogTitle
            sx={{
              pb: 2,
              px: 3,
              pt: 3,
              border: "none",
              display: "flex",
              alignItems: "center",
              gap: 2,
            }}
          >
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 40,
                height: 40,
                borderRadius: "50%",
                bgcolor: "error.main",
                color: "white",
              }}
            >
              <DeleteIcon sx={{ fontSize: 20 }} />
            </Box>
            <Typography variant="h5" component="div" sx={{ fontWeight: 600 }}>
              Confirm Delete
            </Typography>
          </DialogTitle>
          <DialogContent sx={{ px: 3, pt: 3, pb: 1, border: "none" }}>
            <Typography variant="body1" sx={{ color: "text.primary" }}>
              Are you sure you want to delete this L&D supplied job? This action cannot be undone.
            </Typography>
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 3, pt: 2, gap: 2, border: "none" }}>
            <Button
              onClick={cancelDeleteJob}
              variant="outlined"
              sx={{
                minWidth: 100,
                borderRadius: 2,
                textTransform: "none",
                fontWeight: 500,
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={confirmDeleteJob}
              variant="contained"
              color="error"
              startIcon={<DeleteIcon />}
              sx={{
                minWidth: 120,
                borderRadius: 2,
                textTransform: "none",
                fontWeight: 500,
                boxShadow: "0 4px 12px rgba(244, 67, 54, 0.3)",
                "&:hover": {
                  boxShadow: "0 6px 16px rgba(244, 67, 54, 0.4)",
                },
              }}
            >
              Delete Job
            </Button>
          </DialogActions>
        </Dialog>

        {/* Create L&D Supplied Job Dialog */}
        <Dialog
          open={createDialogOpen}
          onClose={() => {
            setCreateDialogOpen(false);
            setSelectedProject(null);
            setSampleReceiptDate("");
            setTurnaroundTime("");
            setAnalysisDueDate(new Date());
            setSampledBy("");
            setShowCustomTurnaround(false);
          }}
          maxWidth="sm"
          fullWidth
          PaperProps={{ sx: { borderRadius: 3, boxShadow: "0 20px 60px rgba(0, 0, 0, 0.15)" } }}
        >
          <DialogTitle sx={{ pb: 2, px: 3, pt: 3, display: "flex", alignItems: "center", gap: 2 }}>
            <Box sx={{ width: 40, height: 40, borderRadius: "50%", bgcolor: "primary.main", color: "white", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <AddIcon sx={{ fontSize: 20 }} />
            </Box>
            <Typography variant="h5" component="div" sx={{ fontWeight: 600 }}>
              Create New L&D Supplied Job
            </Typography>
          </DialogTitle>
          <DialogContent sx={{ px: 3, pt: 3, pb: 1 }}>
            <Box sx={{ mt: 2, display: "flex", flexDirection: "column", gap: 3 }}>
              {Array.isArray(projects) && projects.length > 0 ? (
                <>
                  <Autocomplete
                    options={projects}
                    getOptionLabel={(option) => `${option.projectID || "N/A"} - ${option.name || "Unnamed Project"}`}
                    value={selectedProject}
                    onChange={(e, newValue) => setSelectedProject(newValue)}
                    isOptionEqualToValue={(option, value) => option._id === value._id}
                    renderInput={(params) => (
                      <TextField {...params} label="Select Project" placeholder="Search for a project..." required fullWidth />
                    )}
                    renderOption={(props, option) => (
                      <li {...props}>
                        <Box>
                          <Typography variant="body1">{option.projectID || "N/A"} - {option.name || "Unnamed Project"}</Typography>
                          <Typography variant="body2" color="text.secondary">Client: {option.client?.name || "Not specified"}</Typography>
                        </Box>
                      </li>
                    )}
                  />
                  <TextField
                    select
                    fullWidth
                    label="Sampled by (LAA)"
                    value={sampledBy}
                    onChange={(e) => setSampledBy(e.target.value)}
                    required
                  >
                    <MenuItem value="">
                      <em>Select an LAA</em>
                    </MenuItem>
                    {activeLAAs.map((assessor) => {
                      const name = `${assessor.firstName} ${assessor.lastName}`;
                      return (
                        <MenuItem key={assessor._id} value={name}>
                          {name}
                        </MenuItem>
                      );
                    })}
                  </TextField>
                  <TextField
                    fullWidth
                    label="Sample Receipt Date"
                    type="date"
                    value={sampleReceiptDate}
                    onChange={(e) => {
                      setSampleReceiptDate(e.target.value);
                      if (sampleReceiptDateError) setSampleReceiptDateError(false);
                    }}
                    InputLabelProps={{ shrink: true }}
                    error={sampleReceiptDateError}
                    InputProps={{
                      endAdornment: (
                        <InputAdornment position="end">
                          <Button size="small" onClick={() => setSampleReceiptDate(getTodayInSydney())} sx={{ textTransform: "none", minWidth: "auto" }}>
                            Today
                          </Button>
                        </InputAdornment>
                      ),
                    }}
                  />
                  {sampleReceiptDateError && (
                    <Typography variant="body2" sx={{ color: "error.main" }}>Enter the sample receipt date to create the new job.</Typography>
                  )}
                  <Box sx={{ mt: 1 }}>
                    <Typography variant="h6" sx={{ mb: 2 }}>Turnaround</Typography>
                    <Box sx={{ display: "flex", gap: 2, mb: 2, flexWrap: "wrap" }}>
                      <Button
                        variant={turnaroundTime === "3 day" ? "contained" : "outlined"}
                        onClick={() => {
                          const base = sampleReceiptDate ? new Date(sampleReceiptDate) : new Date();
                          setTurnaroundTime("3 day");
                          setAnalysisDueDate(addBusinessDays(base, 3));
                          setShowCustomTurnaround(false);
                        }}
                        sx={{ minWidth: 100, borderRadius: 2, textTransform: "none", fontWeight: 500 }}
                      >
                        3 day
                      </Button>
                      <Button
                        variant={turnaroundTime === "24 hours" ? "contained" : "outlined"}
                        onClick={() => {
                          const base = sampleReceiptDate ? new Date(sampleReceiptDate) : new Date();
                          setTurnaroundTime("24 hours");
                          setAnalysisDueDate(addBusinessDays(base, 1));
                          setShowCustomTurnaround(false);
                        }}
                        sx={{ minWidth: 100, borderRadius: 2, textTransform: "none", fontWeight: 500 }}
                      >
                        24 hours
                      </Button>
                      <Button
                        variant={showCustomTurnaround ? "contained" : "outlined"}
                        onClick={() => {
                          setShowCustomTurnaround(true);
                          setTurnaroundTime("");
                          setAnalysisDueDate(new Date());
                        }}
                        sx={{ minWidth: 100, borderRadius: 2, textTransform: "none", fontWeight: 500 }}
                      >
                        Custom
                      </Button>
                    </Box>
                    {(turnaroundTime === "3 day" || turnaroundTime === "24 hours") && analysisDueDate && (
                      <Typography variant="body2" color="text.secondary" sx={{ mt: 1, fontStyle: "italic" }}>
                        Analysis due: {format(analysisDueDate instanceof Date ? analysisDueDate : new Date(analysisDueDate), "dd/MM/yyyy HH:mm")}
                      </Typography>
                    )}
                    {showCustomTurnaround && (
                      <Box sx={{ mt: 2 }}>
                        <LocalizationProvider dateAdapter={AdapterDateFns}>
                          <DateTimePicker
                            label="Analysis Due Date & Time"
                            value={analysisDueDate instanceof Date ? analysisDueDate : new Date(analysisDueDate)}
                            onChange={(v) => setAnalysisDueDate(v)}
                            slots={{ textField: TextField }}
                            slotProps={{ textField: { fullWidth: true } }}
                            format="dd/MM/yyyy HH:mm"
                          />
                        </LocalizationProvider>
                      </Box>
                    )}
                  </Box>
                </>
              ) : (
                <Typography variant="body2" color="text.secondary">
                  {projects.length === 0 ? "No projects available." : "Loading projects..."}
                </Typography>
              )}
            </Box>
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 3, pt: 2, gap: 2 }}>
            <Button
              onClick={() => {
                setCreateDialogOpen(false);
                setSelectedProject(null);
                setSampleReceiptDate("");
                setTurnaroundTime("");
                setAnalysisDueDate(new Date());
                setSampledBy("");
                setShowCustomTurnaround(false);
              }}
              variant="outlined"
              sx={{ minWidth: 100, borderRadius: 2, textTransform: "none", fontWeight: 500 }}
            >
              Cancel
            </Button>
            <Button
              onClick={handleCreateJob}
              variant="contained"
              disabled={!selectedProject || !sampledBy.trim() || creatingJob || !projects?.length}
              startIcon={<AddIcon />}
              sx={{ minWidth: 120, borderRadius: 2, textTransform: "none", fontWeight: 500 }}
            >
              {creatingJob ? "Creating..." : "Create Job"}
            </Button>
          </DialogActions>
        </Dialog>
      </Box>
    </Container>
  );
};

export default LDsuppliedJobs;
