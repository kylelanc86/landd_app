import React, { useState, useEffect, useCallback, useRef } from "react";
import { useParams, useLocation, useNavigate, Link } from "react-router-dom";
import { useSnackbar } from "../../context/SnackbarContext";
import {
  Box,
  Typography,
  Button,
  Alert,
  FormControl,
  Select,
  MenuItem,
  Chip,
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  TextField,
  InputLabel,
  Grid,
  IconButton,
  ImageList,
  ImageListItem,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import DownloadIcon from "@mui/icons-material/Download";
import HdIcon from "@mui/icons-material/Hd";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArchiveIcon from "@mui/icons-material/Archive";
import AssessmentIcon from "@mui/icons-material/Assessment";
import EditIcon from "@mui/icons-material/Edit";
import SaveIcon from "@mui/icons-material/Save";
import CancelIcon from "@mui/icons-material/Cancel";
import UploadIcon from "@mui/icons-material/Upload";
import ReportCategories from "./ReportCategories";
import ReportsList from "./ReportsList";
import api, {
  projectService,
  sampleService,
  clientService,
  clientSuppliedJobsService,
  leadAirSampleService,
} from "../../services/api";
import reportService from "../../services/reportService";
import { generateShiftReport } from "../../utils/generateShiftReport";
import { generateLeadMonitoringShiftReport } from "../../utils/generateLeadMonitoringShiftReport";
import { generateFibreIDReport } from "../../utils/generateFibreIDReport";
import ProjectLogModalWrapper from "./ProjectLogModalWrapper";
import { useProjectStatuses } from "../../context/ProjectStatusesContext";
import { useAuth } from "../../context/AuthContext";
import { getTodayInSydney } from "../../utils/dateUtils";
import {
  AIR_SAMPLING_SLUG,
  SAMPLE_TYPE_SLUGS,
} from "../laboratory-services/mycometerConstants";
import { ReportRevisionDialogs } from "./ReportRevisionDialogs";
import { saveFileToDevice } from "../../utils/imageCompression";
import {
  getAxiosDownloadFilename,
  triggerBlobDownload,
} from "../../utils/downloadFilename";
import OpenJobsDialog, {
  ReviewingJobsDialog,
  getOpenJobsError,
  isClosingProjectStatus,
} from "../../components/OpenJobsDialog";

const ProjectReports = () => {
  const { projectId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [project, setProject] = useState(null);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [availableCategories, setAvailableCategories] = useState([]);
  const [checkingReports, setCheckingReports] = useState(true);
  const categoryCheckIdRef = useRef(0);
  const reportsLoadIdRef = useRef(0);
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [uploadForm, setUploadForm] = useState({
    reportType: "",
    reportDate: getTodayInSydney(),
    description: "",
    asbestosRemovalist: "",
    file: null,
  });
  const [uploading, setUploading] = useState(false);

  // Status editing state
  const [isEditingStatus, setIsEditingStatus] = useState(false);
  const [newStatus, setNewStatus] = useState("");
  const [statusUpdateLoading, setStatusUpdateLoading] = useState(false);
  const [openJobsDialog, setOpenJobsDialog] = useState({
    open: false,
    targetStatus: "",
    openJobs: [],
  });

  // Report processing state
  const [processingReport, setProcessingReport] = useState({
    reportId: null,
    action: null, // 'view' or 'download'
  });

  // COC dialog state
  const [cocDialogOpen, setCocDialogOpen] = useState(false);
  const [cocFullScreenOpen, setCocFullScreenOpen] = useState(false);
  const [selectedCOC, setSelectedCOC] = useState(null);
  const [reportImagesDialog, setReportImagesDialog] = useState({
    open: false,
    loading: false,
    report: null,
    images: [],
  });

  const { showSnackbar } = useSnackbar();

  // Revise dialog state
  const [reviseDialog, setReviseDialog] = useState({
    open: false,
    report: null,
  });
  const [deleteUploadedDialog, setDeleteUploadedDialog] = useState({
    open: false,
    report: null,
  });
  const [deletingUploaded, setDeletingUploaded] = useState(false);

  // Revision reason state
  const [revisionReason, setRevisionReason] = useState("");
  const [revisionError, setRevisionError] = useState(null);
  const [revising, setRevising] = useState(false);
  const [historyDialog, setHistoryDialog] = useState({
    open: false,
    report: null,
  });

  // Get project statuses context
  const { activeStatuses, inactiveStatuses, statusColors } =
    useProjectStatuses();

  // Get auth context for admin check
  const { currentUser } = useAuth();
  const isAdmin =
    currentUser?.role === "admin" || currentUser?.role === "super_admin";

  // Debug logging for admin check
  console.log("ProjectReports - currentUser:", currentUser);
  console.log("ProjectReports - isAdmin:", isAdmin);

  // Function to add project to recent searches
  const addToRecentSearches = useCallback((project) => {
    try {
      if (!project || !project._id) return;

      // Get existing recent searches
      const savedSearches = localStorage.getItem("recentProjectSearches");
      let recentSearches = savedSearches ? JSON.parse(savedSearches) : [];

      // Remove project if it already exists (to move to top)
      recentSearches = recentSearches.filter((p) => p._id !== project._id);

      // Prepare project data for storage
      // Ensure client is properly stored (can be object or populated)
      let clientData = project.client;
      if (clientData && typeof clientData === "object" && clientData._id) {
        // If client is populated, keep the object structure
        clientData = {
          _id: clientData._id,
          name: clientData.name || "",
        };
      }

      const projectToSave = {
        _id: project._id,
        projectID: project.projectID,
        name: project.name,
        client: clientData,
        reports_present: project.reports_present || false,
      };

      // Add to beginning of array
      recentSearches.unshift(projectToSave);

      // Keep only the most recent 20 projects
      const limitedSearches = recentSearches.slice(0, 20);

      // Save back to localStorage
      localStorage.setItem(
        "recentProjectSearches",
        JSON.stringify(limitedSearches),
      );

      // Dispatch a custom event to notify other components
      window.dispatchEvent(new Event("recentProjectsUpdated"));
    } catch (error) {
      console.error("Error adding project to recent searches:", error);
    }
  }, []);

  // Load project details
  useEffect(() => {
    const loadProject = async () => {
      try {
        const response = await projectService.getById(projectId);
        const projectData = response.data;
        setProject(projectData);
        setNewStatus(projectData.status || "");

        // Add project to recent searches when accessed
        addToRecentSearches(projectData);
      } catch (err) {
        console.error("Error loading project:", err);
        setError("Failed to load project details");
      }
    };
    loadProject();
  }, [projectId, addToRecentSearches]);

  // Check which report categories have data for this project
  const checkAvailableCategories = useCallback(async () => {
    if (!projectId) return;

    const checkId = ++categoryCheckIdRef.current;
    setCheckingReports(true);

    try {
      const available = await reportService.getAvailableCategories(projectId);

      if (categoryCheckIdRef.current === checkId) {
        setAvailableCategories(Array.isArray(available) ? available : []);
      }
    } catch (error) {
      console.error("Error checking available categories:", error);
      if (categoryCheckIdRef.current === checkId) {
        setAvailableCategories([]);
      }
    } finally {
      if (categoryCheckIdRef.current === checkId) {
        setCheckingReports(false);
      }
    }
  }, [projectId]);

  useEffect(() => {
    if (projectId) {
      checkAvailableCategories();
    }
  }, [projectId, checkAvailableCategories]);

  // Handle status update
  const handleStatusUpdate = async () => {
    if (!newStatus || newStatus === project.status) {
      setIsEditingStatus(false);
      return;
    }

    setStatusUpdateLoading(true);
    try {
      await projectService.update(projectId, { status: newStatus });
      setProject((prev) => ({ ...prev, status: newStatus }));
      setIsEditingStatus(false);
      setError(null);
    } catch (err) {
      const openJobsError = getOpenJobsError(err);
      if (openJobsError) {
        setOpenJobsDialog({
          open: true,
          targetStatus: openJobsError.targetStatus || newStatus,
          openJobs: openJobsError.openJobs,
        });
        setNewStatus(project.status || "");
        setIsEditingStatus(false);
        return;
      }
      console.error("Error updating project status:", err);
      setError("Failed to update project status");
    } finally {
      setStatusUpdateLoading(false);
    }
  };

  // Handle status edit cancel
  const handleStatusEditCancel = () => {
    setNewStatus(project.status || "");
    setIsEditingStatus(false);
  };

  // Get all available statuses (active + inactive)
  const allStatuses = [...(activeStatuses || []), ...(inactiveStatuses || [])];

  // Load reports when category changes
  const loadReports = useCallback(async () => {
    const loadId = ++reportsLoadIdRef.current;
    setLoading(true);
    setError(null);

    let categoryRows = null;
    let uploadedRows = null;
    const publishLoadedReports = () => {
      if (loadId !== reportsLoadIdRef.current) return;
      const bothDone = categoryRows !== null && uploadedRows !== null;
      const uploadedReady = uploadedRows !== null && uploadedRows.length > 0;
      if (!uploadedReady && !bothDone) return;
      const rows = [...(categoryRows || []), ...(uploadedRows || [])];
      rows.sort((a, b) => new Date(b.date) - new Date(a.date));
      setReports(rows);
      setLoading(false);
    };

    const uploadedPromise = fetch(
      `${
        process.env.REACT_APP_API_URL || "http://localhost:5000/api"
      }/uploaded-reports/project/${projectId}?reportType=${selectedCategory}`,
      {
        headers: {
          Authorization: `Bearer ${localStorage.getItem("token")}`,
        },
      },
    )
      .then(async (response) => {
        if (!response.ok) return [];
        const uploadedReports = await response.json();
        if (!Array.isArray(uploadedReports)) return [];
        return uploadedReports.map((report) => ({
          id: report._id,
          date: report.reportDate,
          description: report.description || report.originalFileName,
          additionalInfo:
            `Uploaded by ${report.uploadedBy?.firstName || ""} ${
              report.uploadedBy?.lastName || ""
            }`.trim() || "Unknown",
          type: "uploaded",
          originalFileName: report.originalFileName,
          data: { _id: report._id },
          asbestosRemovalist: report.asbestosRemovalist || "N/A",
        }));
      })
      .catch((error) => {
        console.log(
          "No uploaded reports found for category:",
          selectedCategory,
          error,
        );
        return [];
      })
      .then((rows) => {
        uploadedRows = rows;
        publishLoadedReports();
        return rows;
      });

    try {
      let reportsData = [];

      switch (selectedCategory) {
        case "asbestos-assessment":
          // Get asbestos assessment reports for this project
          try {
            const assessmentReports =
              await reportService.getAsbestosAssessmentReports(projectId);

            if (!assessmentReports || !Array.isArray(assessmentReports)) {
              console.warn(
                "No assessment reports returned or invalid format:",
                assessmentReports,
              );
              reportsData = [];
              break;
            }

            // Map to our standard report format
            reportsData = assessmentReports.map((report) => ({
              id: report.id || report._id,
              date: report.date || report.assessmentDate || report.createdAt,
              description: report.description || "Asbestos Assessment Report",
              additionalInfo: report.assessorName || "N/A",
              status: report.status || "Unknown",
              revision: report.revision || 0,
              reportAuthorisedBy: report.reportAuthorisedBy,
              type: "asbestos_assessment",
              jobType: report.jobType || "asbestos-assessment",
              data: report,
            }));
          } catch (error) {
            console.error("Error fetching asbestos assessment reports:", error);
            reportsData = [];
          }
          break;

        case "asbestos-removal-jobs":
          // Get air monitoring reports (same api client as clearances for consistent auth/baseURL)
          try {
            const res = await api.get(
              `/asbestos-clearances/air-monitoring-reports/${projectId}`,
            );
            const raw = res?.data;
            const airMonitoringReports = Array.isArray(raw)
              ? raw
              : raw?.data ?? raw?.reports ?? [];

            if (airMonitoringReports.length > 0) {
              // Map air monitoring reports to report format
              const shiftReports = airMonitoringReports.map((report) => ({
                id: report._id,
                date: report.date,
                reference: `${report.jobName}-${report.name}`,
                description: "Air Monitoring Report",
                asbestosRemovalist: report.asbestosRemovalist || "N/A",
                additionalInfo: `${report.name} (${report.jobName})`,
                status: report.status,
                revision: report.revision || 0,
                type: "shift",
                data: {
                  shift: {
                    _id: report._id,
                    name: report.name,
                    date: report.date,
                    status: report.status,
                    reportApprovedBy: report.reportApprovedBy,
                    reportIssueDate: report.reportIssueDate,
                    revision: report.revision || 0,
                    ...(report.asbestosRemovalistOverride
                      ? {
                          asbestosRemovalist: report.asbestosRemovalistOverride,
                        }
                      : {}),
                  },
                  job: {
                    _id: report.jobId,
                    name: report.jobName,
                    projectId: {
                      _id: report.projectId,
                      name: report.projectName,
                    },
                  },
                },
              }));

              reportsData.push(...shiftReports);
            }
          } catch (error) {
            console.error("Error fetching air monitoring reports:", error);
          }

          // Get clearances for this project using the dedicated endpoint
          try {
            const clearanceReports =
              await reportService.getClearanceReports(projectId);

            if (
              clearanceReports &&
              Array.isArray(clearanceReports) &&
              clearanceReports.length > 0
            ) {
              // Map clearances to report format (includes enclosure certificates)
              const mappedClearanceReports = clearanceReports.map(
                (clearance) => ({
                  id: clearance.id,
                  date: clearance.date,
                  reference: clearance.reference,
                  description: clearance.description,
                  asbestosRemovalist: clearance.asbestosRemovalist || "N/A",
                  additionalInfo:
                    clearance.additionalInfo ||
                    `${clearance.clearanceType || "Clearance"} Clearance`,
                  status: clearance.status || "Unknown",
                  revision: clearance.revision || 0,
                  type: clearance.type || "clearance",
                  isEnclosureCertificate: Boolean(
                    clearance.isEnclosureCertificate,
                  ),
                  data: clearance,
                }),
              );

              reportsData.push(...mappedClearanceReports);
            }
          } catch (clearanceError) {
            console.error("Error fetching clearances:", clearanceError);
          }

          break;

        case "lead-removal-jobs":
          try {
            const res = await api.get(
              `/lead-clearances/air-monitoring-reports/${projectId}`,
            );
            const raw = res?.data;
            const leadMonitoringReports = Array.isArray(raw)
              ? raw
              : raw?.data ?? raw?.reports ?? [];

            if (leadMonitoringReports.length > 0) {
              const shiftReports = leadMonitoringReports.map((report) => ({
                id: report._id,
                date: report.date,
                reference: `${report.jobName}-${report.name}`,
                description: "Lead Monitoring Report",
                leadAbatementContractor: report.leadAbatementContractor || "N/A",
                additionalInfo: `${report.name} (${report.jobName})`,
                status: report.status,
                revision: report.revision || 0,
                type: "lead_shift",
                data: {
                  shift: {
                    _id: report._id,
                    name: report.name,
                    date: report.date,
                    status: report.status,
                    reportApprovedBy: report.reportApprovedBy,
                    reportIssueDate: report.reportIssueDate,
                    revision: report.revision || 0,
                    supervisor: report.supervisor,
                    defaultSampler: report.defaultSampler,
                  },
                  job: {
                    _id: report.jobId,
                    name: report.jobName,
                    projectId: {
                      _id: report.projectId,
                      name: report.projectName,
                    },
                  },
                },
              }));

              reportsData.push(...shiftReports);
            }
          } catch (error) {
            console.error("Error fetching lead monitoring reports:", error);
          }

          try {
            const leadClearanceReports =
              await reportService.getLeadClearanceReports(projectId);

            if (
              leadClearanceReports &&
              Array.isArray(leadClearanceReports) &&
              leadClearanceReports.length > 0
            ) {
              const mappedClearanceReports = leadClearanceReports.map(
                (clearance) => ({
                  id: clearance.id,
                  date: clearance.date,
                  reference: clearance.reference,
                  description: clearance.description,
                  leadAbatementContractor:
                    clearance.leadAbatementContractor || "N/A",
                  additionalInfo:
                    clearance.additionalInfo || "Lead Clearance",
                  status: clearance.status || "Unknown",
                  revision: clearance.revision || 0,
                  type: "lead_clearance",
                  data: clearance,
                }),
              );

              reportsData.push(...mappedClearanceReports);
            }
          } catch (leadClearanceError) {
            console.error("Error fetching lead clearances:", leadClearanceError);
          }

          break;

        case "fibre-id":
          const fibreIdReports =
            await reportService.getFibreIdReports(projectId);
          reportsData = fibreIdReports.map((report) => ({
            id: report.id,
            date: report.date,
            description: report.description,
            additionalInfo:
              report.supplyType === "ld" ? "L&D Supplied" : undefined,
            status: report.status,
            revision: report.revision || 0,
            type: "fibre_id",
            data: report,
            chainOfCustody: report.chainOfCustody || null,
          }));
          break;

        case "mycometer-sampling": {
          const mycometerReports =
            await reportService.getMycometerReports(projectId);
          reportsData = (Array.isArray(mycometerReports) ? mycometerReports : []).map(
            (report) => ({
              id: report.id,
              jobId: report.jobId,
              sampleType: report.sampleType,
              date: report.date,
              description: report.description,
              additionalInfo: report.additionalInfo,
              status: report.status,
              revision: report.revision || 0,
              type: "mycometer",
              data: report,
            }),
          );
          break;
        }

        case "fibre-count":
          const fibreCountReports =
            await reportService.getFibreCountReports(projectId);
          reportsData = fibreCountReports.map((report) => ({
            id: report.id,
            date: report.date,
            description: report.description,
            additionalInfo:
              report.supplyType === "ld" ? "L&D Supplied" : undefined,
            status: report.status,
            revision: report.revision || 0,
            type: "fibre_count",
            data: report,
            chainOfCustody: report.chainOfCustody || null,
          }));
          break;

        default:
          break;
      }

      categoryRows = reportsData;
      publishLoadedReports();
      await uploadedPromise;
    } catch (err) {
      console.error("Error loading reports:", err);
      if (loadId === reportsLoadIdRef.current) {
        setError("Failed to load reports");
      }
    } finally {
      if (loadId === reportsLoadIdRef.current) {
        setLoading(false);
      }
    }
  }, [selectedCategory, projectId]);

  useEffect(() => {
    const categoryFromNav = location.state?.selectedCategory;
    if (
      categoryFromNav &&
      availableCategories.includes(categoryFromNav) &&
      selectedCategory !== categoryFromNav
    ) {
      setSelectedCategory(categoryFromNav);
    }
  }, [
    location.state?.selectedCategory,
    availableCategories,
    selectedCategory,
  ]);

  useEffect(() => {
    if (!selectedCategory || !projectId) return;
    loadReports();
  }, [selectedCategory, projectId, loadReports]);

  useEffect(() => {
    if (checkingReports) return;
    if (selectedCategory && !availableCategories.includes(selectedCategory)) {
      setSelectedCategory(null);
    }
  }, [availableCategories, selectedCategory, checkingReports]);

  const handleOpenReportSummary = (report) => {
    const reportId = report.id || report.data?._id || report.data?.id;
    if (!reportId) return;

    if (report.type === "mycometer") {
      const slug =
        report.sampleType === "Air Sampling"
          ? AIR_SAMPLING_SLUG
          : SAMPLE_TYPE_SLUGS[report.sampleType];
      if (!report.jobId || !slug) return;
      navigate(`/mycometer-sampling/${report.jobId}/${slug}`, {
        state: {
          returnTo: `/reports/project/${projectId}`,
          selectedCategory: "mycometer-sampling",
        },
      });
      return;
    }

    if (
      report.type === "asbestos_assessment" ||
      report.type === "residential_asbestos_assessment"
    ) {
      const jobType = report.jobType || report.data?.jobType;
      const itemsPath =
        jobType === "residential-asbestos"
          ? `/surveys/residential-asbestos/${reportId}/items`
          : `/surveys/asbestos-assessment/${reportId}/items`;
      navigate(itemsPath, {
        state: {
          returnTo: `/reports/project/${projectId}`,
          selectedCategory: selectedCategory || "asbestos-assessment",
        },
      });
      return;
    }

    if (
      !["shift", "clearance", "enclosure_certificate"].includes(report?.type)
    ) {
      return;
    }
    navigate(
      `/reports/project/${projectId}/summary/${report.type}/${reportId}`,
      {
        state: {
          ...(location.state || {}),
          selectedCategory,
        },
      },
    );
  };

  const handleExportCSV = async (report) => {
    try {
      if (report.type !== "shift" && report.type !== "lead_shift") {
        showSnackbar(
          "CSV export is only available for air monitoring reports",
          "info",
        );
        return;
      }

      const reportId = report.id || report.data?._id || report.data?.id;
      setProcessingReport({ reportId: reportId, action: "csv" });
      showSnackbar("Exporting air monitoring shift data to CSV...", "info");

      const { shift, job } = report.data;

      if (report.type === "lead_shift") {
        const samplesResponse = await leadAirSampleService.getByShift(shift._id);
        const samplesWithAnalysis = await Promise.all(
          (samplesResponse.data || []).map(async (sample) => {
            if (!sample.analysis) {
              const completeSample = await leadAirSampleService.getById(
                sample._id,
              );
              return completeSample.data;
            }
            return sample;
          }),
        );

        let projectData = job.projectId;
        if (projectData && typeof projectData === "string") {
          const projectResponse = await projectService.getById(projectData);
          projectData = projectResponse.data;
        }

        const { default: leadRemovalJobService } =
          await import("../../services/leadRemovalJobService");
        const fullJobDataResponse = await leadRemovalJobService.getById(
          job._id,
        );
        const fullJobData = fullJobDataResponse.data;

        const escapeCsvCell = (value) => {
          if (value === null || value === undefined) return "";
          return `"${String(value).replace(/"/g, '""')}"`;
        };

        const formatDate = (dateStr) => {
          if (!dateStr) return "";
          const d = new Date(dateStr);
          return d.toLocaleDateString("en-AU");
        };

        const formatPersonName = (value) => {
          if (!value) return "";
          if (typeof value === "string") return value;
          if (typeof value === "object") {
            const { firstName, lastName } = value;
            if (firstName || lastName) {
              return [firstName, lastName].filter(Boolean).join(" ").trim();
            }
          }
          return "";
        };

        const csvRows = [
          ["Project ID", projectData?.projectID || ""],
          ["Project Name", projectData?.name || fullJobData?.projectName || ""],
          ["Shift Name", shift?.name || ""],
          ["Sample Date", shift?.date ? formatDate(shift.date) : ""],
          [
            "Description of Works",
            shift?.descriptionOfWorks || fullJobData?.description || "",
          ],
          [
            "Lead Abatement Contractor",
            fullJobData?.leadAbatementContractor || "",
          ],
          [
            "Supervisor",
            shift?.supervisor
              ? formatPersonName(shift.supervisor)
              : shift?.defaultSampler
                ? formatPersonName(shift.defaultSampler)
                : "",
          ],
          [],
          [],
        ];

        const sampleHeaders = [
          "L&D Sample Ref",
          "Sample Location",
          "Sample Type",
          "Time On",
          "Time Off",
          "Ave Flow (L/min)",
          "Lead Content (μg/filter)",
          "Sampler",
        ];

        csvRows.push(sampleHeaders);

        samplesWithAnalysis.forEach((sample) => {
          csvRows.push([
            sample.fullSampleID || sample.sampleID || "",
            sample.location || "N/A",
            sample.type || "",
            sample.startTime
              ? sample.startTime.split(":").slice(0, 2).join(":")
              : "",
            sample.endTime
              ? sample.endTime.split(":").slice(0, 2).join(":")
              : "",
            sample.averageFlowrate ?? "",
            sample.analysis?.leadContent ?? "",
            sample.sampler
              ? formatPersonName(sample.sampler)
              : sample.collectedBy
                ? formatPersonName(sample.collectedBy)
                : "",
          ]);
        });

        const csvContent = csvRows
          .map((row) =>
            row.length ? row.map((cell) => escapeCsvCell(cell)).join(",") : "",
          )
          .join("\r\n");

        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const link = document.createElement("a");
        const url = URL.createObjectURL(blob);
        link.setAttribute("href", url);

        const projectID = projectData?.projectID || "";
        const shiftName = shift?.name || "shift";
        const shiftDate = shift?.date
          ? formatDate(shift.date).replace(/\//g, "")
          : "";
        link.setAttribute("download", `${projectID}_${shiftName}_${shiftDate}.csv`);

        link.style.visibility = "hidden";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);

        showSnackbar("CSV file downloaded successfully", "success");
        return;
      }

      // Fetch samples for this shift
      const samplesResponse = await sampleService.getByShift(shift._id);

      // Ensure we have complete sample data including analysis
      const samplesWithAnalysis = await Promise.all(
        samplesResponse.data.map(async (sample) => {
          if (!sample.analysis) {
            const completeSample = await sampleService.getById(sample._id);
            return completeSample.data;
          }
          return sample;
        }),
      );

      // Get project data
      let projectData = job.projectId;
      if (projectData && typeof projectData === "string") {
        const projectResponse = await projectService.getById(projectData);
        projectData = projectResponse.data;
      }
      if (
        projectData &&
        projectData.client &&
        typeof projectData.client === "string"
      ) {
        const clientResponse = await clientService.getById(projectData.client);
        projectData.client = clientResponse.data;
      }

      // Get full job data
      const { default: asbestosRemovalJobService } =
        await import("../../services/asbestosRemovalJobService");
      const fullJobDataResponse = await asbestosRemovalJobService.getById(
        job._id,
      );
      const fullJobData = fullJobDataResponse.data;

      // Helper function to escape CSV values
      const escapeCsvCell = (value) => {
        if (value === null || value === undefined) return "";
        return `"${String(value).replace(/"/g, '""')}"`;
      };

      // Helper to format date
      const formatDate = (dateStr) => {
        if (!dateStr) return "";
        const d = new Date(dateStr);
        return d.toLocaleDateString("en-AU");
      };

      // Helper to format person name
      const formatPersonName = (value) => {
        if (!value) return "";
        if (typeof value === "string") return value;
        if (typeof value === "object") {
          const { firstName, lastName } = value;
          if (firstName || lastName) {
            return [firstName, lastName].filter(Boolean).join(" ").trim();
          }
        }
        return "";
      };

      // Helper to format time
      const formatTime = (timeStr) => {
        if (!timeStr) return "";
        return timeStr.split(":").slice(0, 2).join(":");
      };

      // Build CSV rows
      const csvRows = [];

      // Add header information
      csvRows.push(["Project ID", projectData?.projectID || ""]);
      csvRows.push(["Project Name", projectData?.name || ""]);
      csvRows.push(["Shift Name", shift?.name || ""]);
      csvRows.push(["Sample Date", shift?.date ? formatDate(shift.date) : ""]);
      csvRows.push([
        "Description of Works",
        shift?.descriptionOfWorks || fullJobData?.description || "",
      ]);
      csvRows.push([
        "Asbestos Removalist",
        fullJobData?.asbestosRemovalist || "",
      ]);
      csvRows.push([
        "Supervisor",
        shift?.supervisor
          ? formatPersonName(shift.supervisor)
          : shift?.defaultSampler
            ? formatPersonName(shift.defaultSampler)
            : "",
      ]);
      csvRows.push(["Analysed By", shift?.analysedBy || ""]);
      csvRows.push([
        "Analysis Date",
        shift?.analysisDate ? formatDate(shift.analysisDate) : "",
      ]);
      csvRows.push([]); // Empty row
      csvRows.push([]); // Empty row

      // Define sample column headers
      const sampleHeaders = [
        "L&D Sample Ref",
        "Sample Location",
        "Sample Type",
        "Time On",
        "Time Off",
        "Ave Flow (L/min)",
        "Field Count",
        "Fibre Count",
        "Reported AFC",
        "Sampler",
        "Analyst",
      ];

      csvRows.push(sampleHeaders);

      // Add sample data rows
      samplesWithAnalysis.forEach((sample) => {
        // Format location with type indicator
        let location = sample.location || "N/A";
        if (sample.type) {
          if (sample.type.toLowerCase() === "exposure") {
            location = `${location} (E)`;
          } else if (sample.type.toLowerCase() === "clearance") {
            location = `${location} (C)`;
          }
        }

        // Format reported concentration
        let reportedConc = "";
        if (sample.analysis) {
          if (
            sample.analysis.uncountableDueToDust === true ||
            sample.analysis.uncountableDueToDust === "true"
          ) {
            reportedConc = "UDD";
          } else if (
            sample.analysis.edgesDistribution === "fail" ||
            sample.analysis.backgroundDust === "fail"
          ) {
            reportedConc = "Uncountable";
          } else if (sample.analysis.reportedConcentration) {
            const conc = sample.analysis.reportedConcentration;
            if (typeof conc === "string" && conc.startsWith("<")) {
              reportedConc = conc;
            } else if (typeof conc === "number") {
              reportedConc = conc.toFixed(2);
            } else {
              reportedConc = conc.toString();
            }
          }
        }

        const row = [
          sample.fullSampleID || sample.sampleID || "",
          location,
          sample.type || "",
          formatTime(sample.startTime),
          formatTime(sample.endTime),
          sample.averageFlowrate ? sample.averageFlowrate.toFixed(1) : "",
          sample.analysis?.fieldsCounted !== undefined &&
          sample.analysis?.fieldsCounted !== null
            ? sample.analysis.fieldsCounted
            : "",
          sample.analysis?.fibresCounted !== undefined &&
          sample.analysis?.fibresCounted !== null
            ? sample.analysis.fibresCounted
            : "",
          reportedConc,
          formatPersonName(sample.collectedBy || sample.sampler),
          formatPersonName(sample.analysedBy || sample.analysis?.analysedBy),
        ];

        csvRows.push(row);
      });

      // Convert to CSV string
      const csvContent = csvRows
        .map((row) =>
          row.length ? row.map((cell) => escapeCsvCell(cell)).join(",") : "",
        )
        .join("\r\n");

      // Create and download the file
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const link = document.createElement("a");
      const url = URL.createObjectURL(blob);
      link.setAttribute("href", url);

      // Generate filename
      const projectID = projectData?.projectID || "";
      const shiftName = shift?.name || "shift";
      const shiftDate = shift?.date
        ? formatDate(shift.date).replace(/\//g, "")
        : "";
      const filename = `${projectID}_${shiftName}_${shiftDate}.csv`;

      link.setAttribute("download", filename);
      link.style.visibility = "hidden";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showSnackbar("CSV file downloaded successfully", "success");
    } catch (err) {
      console.error("Error exporting CSV:", err);
      setError("Failed to export CSV");
      showSnackbar("Failed to export CSV. Please try again.", "error");
    } finally {
      setProcessingReport({ reportId: null, action: null });
    }
  };

  const handleDownloadReport = async (report, options = {}) => {
    const capture = options.capture === true;
    try {
      // Use report.id, or fallback to report.data._id or report.data.id
      const reportId = report.id || report.data?._id || report.data?.id;
      if (!capture) {
      setProcessingReport({ reportId, action: "download" });
      const reportTypeName =
        report.type === "shift"
          ? "Air Monitoring"
          : report.type === "lead_shift"
            ? "Lead Monitoring"
          : report.type === "enclosure_certificate"
            ? "Enclosure Certificate"
          : report.type === "clearance"
            ? "Clearance"
            : report.type === "lead_clearance"
              ? "Lead Clearance"
            : report.type === "fibre_id"
              ? "Fibre ID"
              : report.type === "fibre_count"
                ? "Fibre Count"
                : report.type === "asbestos_assessment"
                  ? "Asbestos Assessment"
                  : report.type === "uploaded"
                    ? "uploaded"
                    : report.type === "mycometer"
                      ? report.sampleType || "Mycometer"
                      : "Report";
      showSnackbar(`Downloading ${reportTypeName} report...`, "info");
      }
      if (report.type === "lead_shift") {
        const { shift, job } = report.data;
        const samplesResponse = await leadAirSampleService.getByShift(shift._id);
        const samplesWithAnalysis = samplesResponse.data || [];

        let projectData = job.projectId;
        if (projectData && typeof projectData === "string") {
          const projectResponse = await projectService.getById(projectData);
          projectData = projectResponse.data;
        }
        if (
          projectData &&
          projectData.client &&
          typeof projectData.client === "string"
        ) {
          const clientResponse = await clientService.getById(projectData.client);
          projectData.client = clientResponse.data;
        }

        const { default: leadRemovalJobService } =
          await import("../../services/leadRemovalJobService");
        const fullJobDataResponse = await leadRemovalJobService.getById(
          job._id,
        );
        const fullJobData = fullJobDataResponse.data;

        const projectForReport = {
          ...(projectData || {}),
          name:
            fullJobData?.projectName ||
            projectData?.name ||
            job.projectId?.name,
        };

        const leadMonitoringPdf = await generateLeadMonitoringShiftReport({
          shift,
          job: fullJobData,
          samples: samplesWithAnalysis,
          project: projectForReport,
          openInNewTab: false,
          returnPdfBundle: capture,
        });
        if (capture) return dataUrlBundleToPdf(leadMonitoringPdf);
      } else if (report.type === "shift") {
        const { shift, job } = report.data;
        const samplesResponse = await sampleService.getByShift(shift._id);

        const samplesWithAnalysis = await Promise.all(
          samplesResponse.data.map(async (sample) => {
            if (!sample.analysis) {
              const completeSample = await sampleService.getById(sample._id);
              return completeSample.data;
            }
            return sample;
          }),
        );

        let projectData = job.projectId;
        if (projectData && typeof projectData === "string") {
          const projectResponse = await projectService.getById(projectData);
          projectData = projectResponse.data;
        }
        if (
          projectData &&
          projectData.client &&
          typeof projectData.client === "string"
        ) {
          const clientResponse = await clientService.getById(
            projectData.client,
          );
          projectData.client = clientResponse.data;
        }

        // Get the full job data with all necessary fields
        const { default: asbestosRemovalJobService } =
          await import("../../services/asbestosRemovalJobService");
        const fullJobDataResponse = await asbestosRemovalJobService.getById(
          job._id,
        );
        const fullJobData = fullJobDataResponse.data; // Extract the actual data from axios response

        // Create enhanced job object with all required data
        // The backend now provides the client data in fullJobData.projectId.client
        const enhancedJob = {
          ...fullJobData,
          // Use the project data from the job response (which now includes populated client)
          projectId: fullJobData.projectId || projectData,
          // Ensure asbestos removalist is available
          asbestosRemovalist: fullJobData.asbestosRemovalist,
          // Ensure description is available
          description:
            fullJobData.description ||
            `Asbestos removal work at ${
              fullJobData.projectId?.name || projectData?.name
            }`,
        };

        // Get sampler information from samples (more reliable than shift fields)
        const uniqueSamplers = [
          ...new Set(
            samplesWithAnalysis
              .map((sample) => {
                if (
                  sample.collectedBy &&
                  typeof sample.collectedBy === "object"
                ) {
                  return `${sample.collectedBy.firstName || ""} ${
                    sample.collectedBy.lastName || ""
                  }`.trim();
                }
                return sample.collectedBy || "";
              })
              .filter(Boolean),
          ),
        ];

        const primarySampler = uniqueSamplers[0] || "N/A";

        // Enhance shift data with any missing fields
        const enhancedShift = {
          ...shift,
          // Ensure analysis date is available (use shift date if analysis date not available)
          analysisDate: shift.analysisDate || shift.date,
          // Ensure description of works is available
          descriptionOfWorks:
            shift.descriptionOfWorks || enhancedJob.description,
          // Use sampler information from samples as fallback
          supervisor:
            shift.supervisor ||
            (primarySampler !== "N/A"
              ? {
                  firstName: primarySampler.split(" ")[0],
                  lastName: primarySampler.split(" ").slice(1).join(" "),
                }
              : null),
          defaultSampler: shift.defaultSampler,
        };

        const shiftPdf = await generateShiftReport({
          shift: enhancedShift,
          job: enhancedJob,
          samples: samplesWithAnalysis,
          project: projectData,
          openInNewTab: false,
          returnPdfBundle: capture,
          sitePlanData: enhancedShift.sitePlan
            ? {
                sitePlan: enhancedShift.sitePlan,
                sitePlanData: enhancedShift.sitePlanData,
              }
            : null,
        });
        if (capture) return dataUrlBundleToPdf(shiftPdf);
      } else if (report.type === "enclosure_certificate") {
        const {
          generateEnclosureCertificatePDF,
          downloadEnclosureCertificateByClearanceId,
        } = await import("../../utils/templatePDFGenerator");
        const { default: asbestosClearanceService } =
          await import("../../services/asbestosClearanceService");
        const clearanceId = report.id || report.data?.id || report.data?._id;
        const fullClearance =
          await asbestosClearanceService.getById(clearanceId);

        const hasRetainedPdf = Boolean(
          fullClearance?.enclosureCertificatePdfReadyAt ||
            fullClearance?.enclosureCertificateMergedPdfPath,
        );

        if (capture) {
          const enclosurePdf = await generateEnclosureCertificatePDF(fullClearance, {
            returnBlob: true,
          });
          return { blob: enclosurePdf.blob, filename: enclosurePdf.filename };
        }
        if (hasRetainedPdf) {
          try {
            await downloadEnclosureCertificateByClearanceId(clearanceId);
          } catch (downloadErr) {
            console.warn(
              "Retained enclosure certificate PDF unavailable, regenerating:",
              downloadErr,
            );
            await generateEnclosureCertificatePDF(fullClearance);
          }
        } else {
          await generateEnclosureCertificatePDF(fullClearance);
        }
      } else if (report.type === "clearance") {
        // Generate clearance report PDF using the new template system
        const { generateHTMLTemplatePDF } =
          await import("../../utils/templatePDFGenerator");

        // Get the full clearance data
        const { default: asbestosClearanceService } =
          await import("../../services/asbestosClearanceService");
        // Use report.id or report.data.id (backend returns 'id', not '_id')
        const clearanceId = report.id || report.data?.id || report.data?._id;
        const fullClearance =
          await asbestosClearanceService.getById(clearanceId);

        // Fix the LAA field to use the populated user data instead of the user ID
        const enhancedClearance = {
          ...fullClearance,
          LAA:
            fullClearance.createdBy?.firstName &&
            fullClearance.createdBy?.lastName
              ? `${fullClearance.createdBy.firstName} ${fullClearance.createdBy.lastName}`
              : fullClearance.LAA,
        };

        // Generate and download the PDF
        const clearancePdf = await generateHTMLTemplatePDF("asbestos-clearance", enhancedClearance, {
          openInNewTab: false,
          returnBlob: capture,
        });
        if (capture) {
          return { blob: clearancePdf.blob, filename: clearancePdf.filename };
        }
      } else if (report.type === "lead_clearance") {
        const { generateHTMLTemplatePDF } =
          await import("../../utils/templatePDFGenerator");
        const { default: leadClearanceService } =
          await import("../../services/leadClearanceService");
        const clearanceId = report.id || report.data?.id || report.data?._id;
        const fullClearance = await leadClearanceService.getById(clearanceId);

        const enhancedClearance = {
          ...fullClearance,
          consultant:
            fullClearance.createdBy?.firstName &&
            fullClearance.createdBy?.lastName
              ? `${fullClearance.createdBy.firstName} ${fullClearance.createdBy.lastName}`
              : fullClearance.consultant,
        };

        const leadClearancePdf = await generateHTMLTemplatePDF("lead-clearance", enhancedClearance, {
          openInNewTab: false,
          returnBlob: capture,
        });
        if (capture) {
          return { blob: leadClearancePdf.blob, filename: leadClearancePdf.filename };
        }
      } else if (report.type === "asbestos_assessment") {
        const assessmentId =
          report.id || report.data?.id || report.data?._id;
        const { default: asbestosAssessmentService } =
          await import("../../services/asbestosAssessmentService");
        const fullAssessment = await asbestosAssessmentService.getById(
          assessmentId,
        );
        const isResidential =
          fullAssessment?.jobType === "residential-asbestos";
        const { blob: pdfBlob, filename } =
          await asbestosAssessmentService.generateAsbestosAssessmentPdf(
            fullAssessment,
            { isResidential },
          );
        if (capture) return { blob: pdfBlob, filename };
        triggerBlobDownload(pdfBlob, filename);
        showSnackbar("Asbestos assessment report downloaded", "success");
      } else if (report.type === "fibre_id") {
        // Generate and download the fibre ID report PDF
        const jobId = report.data.id || report.data._id;

        // Fetch the full job data with samples
        const jobResponse = await clientSuppliedJobsService.getById(jobId);
        const fullJob = jobResponse.data;

        // Get samples from the job
        const sampleItems = fullJob.samples || [];

        // Get analyst from first analysed sample or job analyst
        let analyst = null;
        const analysedSample = sampleItems.find((s) => s.analysedBy);
        if (analysedSample?.analysedBy) {
          if (
            typeof analysedSample.analysedBy === "object" &&
            analysedSample.analysedBy.firstName
          ) {
            analyst = `${analysedSample.analysedBy.firstName} ${analysedSample.analysedBy.lastName}`;
          } else if (typeof analysedSample.analysedBy === "string") {
            analyst = analysedSample.analysedBy;
          }
        } else if (fullJob.analyst) {
          analyst = fullJob.analyst;
        }

        // If no analyst found, default to "Unknown Analyst"
        if (!analyst) {
          analyst = "Unknown Analyst";
        }

        const isLdSupplied = fullJob.supplyType === "ld";

        // Prepare sample items for the report
        const sampleItemsForReport = sampleItems
          .filter(
            (item) =>
              item.analysisData && item.analysisData.isAnalysed === true,
          )
          .map((item, index) => ({
            itemNumber: index + 1,
            sampleReference: isLdSupplied
              ? item.clientReference || `Sample ${index + 1}`
              : item.labReference || `Sample ${index + 1}`,
            labReference: item.labReference || `Sample ${index + 1}`,
            locationDescription: isLdSupplied
              ? item.analysisData?.sampleDescription || item.sampleDescription || "N/A"
              : item.clientReference || item.sampleDescription || "N/A",
            ...(isLdSupplied ? {} : { clientReference: item.clientReference }),
            analysisData: item.analysisData,
          }));

        // Create an assessment-like object for the report generator
        const assessmentForReport = {
          _id: fullJob._id,
          projectId: fullJob.projectId,
          jobType: fullJob.jobType,
          supplyType: fullJob.supplyType || "client",
          status: fullJob.status,
          analysisDate: fullJob.analysisDate,
          sampleReceiptDate: fullJob.sampleReceiptDate,
          LAA: isLdSupplied ? fullJob.sampledBy || null : undefined,
          revision: fullJob.revision || 0,
          reportReference: fullJob.reportReference || null,
        };

        // Generate and download the PDF
        const fibreIdPdf = await generateFibreIDReport({
          assessment: assessmentForReport,
          sampleItems: sampleItemsForReport,
          analyst: analyst,
          openInNewTab: false,
          returnPdfData: false,
          returnPdfBundle: capture,
          reportApprovedBy: fullJob.reportApprovedBy || null,
          reportIssueDate: fullJob.reportIssueDate || null,
        });
        if (capture) return dataUrlBundleToPdf(fibreIdPdf);
      } else if (report.type === "fibre_count") {
        // Generate and download the fibre count report PDF
        const jobId = report.data.id || report.data._id;

        // Fetch the full job data with samples
        const jobResponse = await clientSuppliedJobsService.getById(jobId);
        const fullJob = jobResponse.data;

        // Get samples from the job
        const sampleItems = fullJob.samples || [];

        // Get analyst from first analyzed sample or job analyst
        let analyst = null;
        const analysedSample = sampleItems.find((s) => s.analysedBy);
        if (analysedSample?.analysedBy) {
          if (
            typeof analysedSample.analysedBy === "object" &&
            analysedSample.analysedBy.firstName
          ) {
            analyst = `${analysedSample.analysedBy.firstName} ${analysedSample.analysedBy.lastName}`;
          } else if (typeof analysedSample.analysedBy === "string") {
            analyst = analysedSample.analysedBy;
          }
        } else if (fullJob.analyst) {
          analyst = fullJob.analyst;
        }

        // If no analyst found, default to "Unknown Analyst"
        if (!analyst) {
          analyst = "Unknown Analyst";
        }

        // Transform sample items to match air monitoring format
        const transformedSamples = sampleItems.map((item, index) => {
          return {
            fullSampleID: item.labReference || `Sample-${index + 1}`,
            sampleID: item.labReference || `Sample-${index + 1}`,
            location: item.clientReference || item.locationDescription || "N/A",
            // No time or flowrate for client supplied
            startTime: null,
            endTime: null,
            averageFlowrate: null,
            // Use analysisData from sample item
            analysis: item.analysisData
              ? {
                  fieldsCounted: item.analysisData.fieldsCounted,
                  fibresCounted: item.analysisData.fibresCounted,
                  edgesDistribution: item.analysisData.edgesDistribution,
                  backgroundDust: item.analysisData.backgroundDust,
                  // No reported concentration for client supplied
                  reportedConcentration: null,
                }
              : null,
          };
        });

        // Create a mock shift-like object for PDF generation
        const mockShift = {
          _id: fullJob._id,
          descriptionOfWorks:
            fullJob.projectId?.name || "Client Supplied Fibre Count",
          date: fullJob.sampleReceiptDate || new Date(),
          analysedBy: analyst || "N/A",
          analysisDate: fullJob.analysisDate || new Date(),
          reportApprovedBy: fullJob.reportApprovedBy || null,
          reportIssueDate: fullJob.reportIssueDate || null,
          reportReference: fullJob.reportReference || null,
          revision: fullJob.revision || 0,
        };

        // Create a job-like object with projectId populated
        const jobForPDF = {
          projectId: fullJob.projectId,
          asbestosRemovalist: null, // Not applicable for client supplied
        };

        // Generate the PDF using air monitoring format
        const fibreCountPdf = await generateShiftReport({
          shift: mockShift,
          job: jobForPDF,
          samples: transformedSamples,
          project: fullJob.projectId,
          openInNewTab: false,
          returnPdfBundle: capture,
          isClientSupplied: true, // Flag to indicate we want fibre count format
        });
        if (capture) return dataUrlBundleToPdf(fibreCountPdf);
      } else if (report.type === "mycometer") {
        const sampleType = report.sampleType || report.data?.sampleType;
        const jobId = report.jobId || report.data?.jobId;
        if (!jobId || !sampleType) {
          showSnackbar("Could not determine the Mycometer report to download.", "error");
          return;
        }
        if (!["Surface Fungi", "Air Sampling", "Air Fungi", "Air Allergen"].includes(sampleType)) {
          const unavailable = new Error("A PDF is not available for this Mycometer report.");
          if (capture) throw unavailable;
          showSnackbar("A PDF is not available for this Mycometer report.", "info");
          return;
        }

        const { mycometerJobsService } = await import("../../services/api");
        const jobResponse = await mycometerJobsService.getById(jobId);
        const jobData = jobResponse.data;
        const samplingMeta = (jobData.samplingMeta || []).find(
          (item) => item.sampleType === sampleType,
        );
        const analysisMeta = (jobData.analysisMeta || []).find(
          (item) => item.sampleType === sampleType,
        );
        const typeSamples = (jobData.samples || []).filter(
          (sample) => sample.sampleType === sampleType,
        );
        const reportArgs = {
          job: jobData,
          samples: typeSamples,
          samplingMeta,
          analysisMeta,
          project: jobData.projectId,
          openInNewTab: false,
        };

        if (
          sampleType === "Air Sampling" ||
          sampleType === "Air Fungi" ||
          sampleType === "Air Allergen"
        ) {
          const { generateMycometerAirReport } = await import(
            "../../utils/generateMycometerAirFaiReport"
          );
          const airPdf = await generateMycometerAirReport({
            job: jobData,
            project: jobData.projectId,
            openInNewTab: false,
            returnPdfBundle: capture,
          });
          if (capture) return dataUrlBundleToPdf(airPdf);
        } else {
          const { generateMycometerSurfaceFungiReport } = await import(
            "../../utils/generateMycometerSurfaceFungiReport"
          );
          const surfacePdf = await generateMycometerSurfaceFungiReport({
            ...reportArgs,
            openInNewTab: false,
            returnPdfBundle: capture,
          });
          if (capture) return dataUrlBundleToPdf(surfacePdf);
        }
      } else if (report.type === "uploaded") {
        const response = await api.get(
          `/uploaded-reports/download/${reportId}`,
          { responseType: "blob" },
        );
        const filename = getAxiosDownloadFilename(
          response,
          report.originalFileName || report.description || "uploaded-report",
        );
        triggerBlobDownload(response.data, filename);
      }
    } catch (err) {
      if (capture) throw err;
      console.error("Error downloading report:", err);
      setError("Failed to download report");
      showSnackbar("Failed to download report. Please try again.", "error");
    } finally {
      if (!capture) {
        setProcessingReport({ reportId: null, action: null });
      }
    }
  };

  const dataUrlBundleToPdf = (bundle) => {
    const dataUrl = bundle?.dataUrl || bundle;
    if (typeof dataUrl !== "string" || !dataUrl.includes(",")) {
      throw new Error("The PDF could not be generated.");
    }
    const [header, base64] = dataUrl.split(",");
    const mimeMatch = header.match(/:(.*?);/);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return {
      blob: new Blob([bytes], { type: mimeMatch?.[1] || "application/pdf" }),
      filename: bundle?.filename || "report.pdf",
    };
  };

  const normalizeDataUrl = (value) =>
    typeof value === "string" && value.startsWith("data:image/") ? value : null;

  const collectImagesFromItems = (items = []) => {
    const images = [];
    (items || []).forEach((item, itemIndex) => {
      const itemLabel =
        item?.locationDescription ||
        item?.materialDescription ||
        item?.roomArea ||
        item?.sampleReference ||
        `Item ${itemIndex + 1}`;
      const photos = Array.isArray(item?.photographs) ? item.photographs : [];
      photos.forEach((photo, photoIndex) => {
        const data = normalizeDataUrl(photo?.data);
        if (!data) return;
        const fullResolutionData = normalizeDataUrl(photo?.fullResolutionData);
        images.push({
          id: photo?._id || `${itemIndex}-${photoIndex}`,
          data,
          fullResolutionData,
          label: `${itemLabel} - Photo ${photoIndex + 1}`,
        });
      });
      const legacyPhoto = normalizeDataUrl(item?.photograph);
      if (legacyPhoto) {
        images.push({
          id: `${itemIndex}-legacy`,
          data: legacyPhoto,
          label: `${itemLabel} - Photo`,
        });
      }
    });
    return images;
  };

  const getReportImages = async (report) => {
    const reportId = report?.id || report?.data?.id || report?.data?._id;
    if (!reportId) return [];
    if (report.type === "clearance") {
      const { default: asbestosClearanceService } = await import(
        "../../services/asbestosClearanceService"
      );
      const clearance = await asbestosClearanceService.getById(reportId);
      return collectImagesFromItems(clearance?.items || []);
    }
    if (report.type === "enclosure_certificate") {
      const { default: asbestosClearanceService } = await import(
        "../../services/asbestosClearanceService"
      );
      const clearance = await asbestosClearanceService.getById(reportId);
      const photos = Array.isArray(clearance?.enclosurePhotos)
        ? clearance.enclosurePhotos
        : [];
      return photos
        .map((photo, index) => {
          const data = photo?.data;
          if (!data || typeof data !== "string") return null;
          const normalized = data.startsWith("data:")
            ? data
            : `data:image/jpeg;base64,${data}`;
          return {
            id: `enclosure-${index}`,
            data: normalized,
            label: photo?.description || `Enclosure photo ${index + 1}`,
          };
        })
        .filter(Boolean);
    }
    if (report.type === "lead_clearance") {
      const { default: leadClearanceService } = await import(
        "../../services/leadClearanceService"
      );
      const clearance = await leadClearanceService.getById(reportId);
      return collectImagesFromItems(clearance?.items || []);
    }
    if (report.type === "asbestos_assessment") {
      const { default: asbestosAssessmentService } = await import(
        "../../services/asbestosAssessmentService"
      );
      const assessmentResponse = await asbestosAssessmentService.getById(reportId);
      const assessment = assessmentResponse?.data || assessmentResponse;
      return collectImagesFromItems(assessment?.items || []);
    }
    return collectImagesFromItems(report?.data?.items || []);
  };

  const buildImageFilename = (report, index, dataUrl) => {
    const mimeMatch = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
    const mimeType = mimeMatch?.[1] || "image/jpeg";
    const extMap = {
      "image/jpeg": "jpg",
      "image/jpg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
    };
    const extension = extMap[mimeType] || "jpg";
    const datePart = report?.date
      ? new Date(report.date).toISOString().split("T")[0]
      : "undated";
    return `${report?.type || "report"}-${report?.id || "item"}-${datePart}-image-${index + 1}.${extension}`;
  };

  const downloadImageDataUrl = async (dataUrl, filename) => {
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    const file = new File([blob], filename, { type: blob.type || "image/jpeg" });
    await saveFileToDevice(file, filename);
  };

  const handleOpenReportImages = async (report) => {
    setReportImagesDialog({ open: true, loading: true, report, images: [] });
    try {
      const images = await getReportImages(report);
      setReportImagesDialog({ open: true, loading: false, report, images });
      if (!images.length) {
        showSnackbar("No report images found", "info");
      }
    } catch (error) {
      console.error("Error loading report images:", error);
      setReportImagesDialog({
        open: true,
        loading: false,
        report,
        images: [],
      });
      showSnackbar("Failed to load report images", "error");
    }
  };

  const handleDownloadSingleReportImage = async (
    image,
    index,
    quality = "full",
  ) => {
    try {
      const sourceData =
        quality === "full" ? image.fullResolutionData : image.data;
      if (!sourceData) {
        showSnackbar(
          quality === "full"
            ? "Full-resolution image is not available for this photo"
            : "Compressed image is not available for this photo",
          "error",
        );
        return;
      }
      const filename = buildImageFilename(
        reportImagesDialog.report,
        index,
        sourceData,
      );
      await downloadImageDataUrl(sourceData, filename);
      showSnackbar(
        quality === "full"
          ? "Full-resolution image downloaded"
          : "Compressed image downloaded",
        "success",
      );
    } catch (error) {
      console.error("Error downloading report image:", error);
      showSnackbar("Failed to download image", "error");
    }
  };

  const handleDownloadAllReportImages = async (quality = "full") => {
    if (!reportImagesDialog.images.length) return;
    try {
      let downloaded = 0;
      for (let i = 0; i < reportImagesDialog.images.length; i += 1) {
        const image = reportImagesDialog.images[i];
        const sourceData =
          quality === "full" ? image.fullResolutionData : image.data;
        if (!sourceData) continue;
        const filename = buildImageFilename(
          reportImagesDialog.report,
          i,
          sourceData,
        );
        // Sequential downloads avoid browser throttling.
        // eslint-disable-next-line no-await-in-loop
        await downloadImageDataUrl(sourceData, filename);
        downloaded += 1;
      }
      if (downloaded === 0) {
        showSnackbar(
          quality === "full"
            ? "No full-resolution images available to download"
            : "No compressed images available to download",
          "error",
        );
      } else {
        showSnackbar(
          quality === "full"
            ? `Downloaded ${downloaded} full-resolution image(s)`
            : `Downloaded ${downloaded} compressed image(s)`,
          "success",
        );
      }
    } catch (error) {
      console.error("Error downloading all report images:", error);
      showSnackbar("Failed to download all images", "error");
    }
  };

  const handleDeleteUploadedReport = (report) => {
    if (report?.type !== "uploaded") return;
    setDeleteUploadedDialog({ open: true, report });
  };

  const cancelDeleteUploadedReport = () => {
    if (deletingUploaded) return;
    setDeleteUploadedDialog({ open: false, report: null });
  };

  const confirmDeleteUploadedReport = async () => {
    const report = deleteUploadedDialog.report;
    const reportId = report?.id || report?.data?._id;
    if (!reportId) {
      showSnackbar("Could not determine the uploaded report to delete.", "error");
      setDeleteUploadedDialog({ open: false, report: null });
      return;
    }

    setDeletingUploaded(true);
    setProcessingReport({ reportId, action: "delete" });
    try {
      await api.delete(`/uploaded-reports/${reportId}`);
      showSnackbar("Uploaded report deleted.", "success");
      setDeleteUploadedDialog({ open: false, report: null });
      await checkAvailableCategories();
      await loadReports();
    } catch (error) {
      console.error("Error deleting uploaded report:", error);
      showSnackbar("Failed to delete uploaded report. Please try again.", "error");
    } finally {
      setDeletingUploaded(false);
      setProcessingReport({ reportId: null, action: null });
    }
  };

  const blobToDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("The PDF could not be read."));
      reader.readAsDataURL(blob);
    });

  const buildRevisionError = (error, report) => {
    const data = error?.response?.data;
    const offline = !error?.response && error?.request;
    if (error?.response?.status === 413) {
      return {
        code: "PDF_TOO_LARGE",
        message: "The PDF is too large to store, so the revision was not saved.",
        detail:
          "Contact tech support if this report needs to be revised. The generated PDF is over the size the server can accept.",
        report,
      };
    }
    if (offline) {
      return {
        code: "NETWORK",
        message: "The server could not be reached, so the revision was not saved.",
        detail: "Check your connection and try again.",
        report,
      };
    }
    if (data?.message) {
      return {
        code: data.code || "REVISION_FAILED",
        message: data.message,
        detail: data.detail,
        report,
      };
    }
    return {
      code: "PDF_GENERATE",
      message:
        "The PDF could not be generated, so the revision was not saved.",
      detail: error?.message || "The report generator did not return a PDF.",
      report,
    };
  };

  const closeReviseDialog = () => {
    setReviseDialog({ open: false, report: null });
    setRevisionReason("");
    setRevisionError(null);
    setRevising(false);
  };

  const handleReviseReport = (report) => {
    if (report?.type === "uploaded") return;
    setRevisionError(null);
    setRevisionReason("");
    setReviseDialog({
      open: true,
      report: report,
    });
  };

  const confirmReviseReport = async ({ informal = false } = {}) => {
    const report = reviseDialog.report;
    if (!report) return;
    if (!informal && !revisionReason.trim()) {
      setRevisionError({
        code: "REASON_REQUIRED",
        message: "Enter a reason for this revision.",
        report,
      });
      return;
    }

    setRevising(true);
    setRevisionError(null);
    try {
      const payload = { informal: informal === true };
      if (report.type === "mycometer") {
        payload.reportKey =
          (report.sampleType || report.data?.sampleType) === "Surface Fungi"
            ? "Surface Fungi"
            : "Air Sampling";
      }
      if (!payload.informal) {
        let captured;
        try {
          captured = await handleDownloadReport(report, { capture: true });
        } catch (genErr) {
          setRevisionError(buildRevisionError(genErr, report));
          return;
        }
        if (!captured?.blob || captured.blob.size < 5) {
          setRevisionError({
            code: "PDF_GENERATE",
            message:
              "The PDF could not be generated, so the revision was not saved.",
            detail: "The generator did not return a PDF file.",
            report,
          });
          return;
        }
        if (captured.blob.size > 30 * 1024 * 1024) {
          setRevisionError({
            code: "PDF_TOO_LARGE",
            message:
              "The PDF is too large to store, so the revision was not saved.",
            detail:
              "Contact tech support if this report needs to be revised. The generated PDF is over 30 MB.",
            report,
          });
          return;
        }
        payload.reason = revisionReason.trim();
        payload.filename = captured.filename || "report.pdf";
        payload.pdfBase64 = await blobToDataUrl(captured.blob);
      }

      if (report.type === "lead_shift" || report.type === "shift") {
        const { shiftService } = await import("../../services/api");
        const shiftId =
          report.data?.shift?._id || report.data?._id || report.id;
        if (!shiftId) {
          showSnackbar("Could not determine shift ID for revise.", "error");
          return;
        }

        const res = await shiftService.reviseReport(shiftId, payload);
        const warning = res.data?.notificationWarning;
        if (warning) showSnackbar(warning, "warning");
        const isLead = report.type === "lead_shift";
        showSnackbar(
          res.data?.message ||
            `${isLead ? "Lead monitoring" : "Air monitoring"} report reopened for editing. The job is back in progress — re-authorise when ready.`,
          "success",
        );

        await checkAvailableCategories();
        loadReports();
      } else if (report.type === "lead_clearance") {
        const { default: leadClearanceService } =
          await import("../../services/leadClearanceService");
        const clearanceId = report.id || report.data?.id || report.data?._id;
        if (!clearanceId) {
          showSnackbar("Could not determine clearance ID for revise.", "error");
          return;
        }

        const res = await leadClearanceService.reviseReport(clearanceId, payload);
        if (res?.notificationWarning) showSnackbar(res.notificationWarning, "warning");
        showSnackbar(
          res.data?.message ||
            res.message ||
            "Lead clearance report reopened for editing. The removal job is back in progress — re-authorise when ready.",
          "success",
        );

        await checkAvailableCategories();
        loadReports();
      } else if (
        report.type === "clearance" ||
        report.type === "enclosure_certificate"
      ) {
        const { default: asbestosClearanceService } =
          await import("../../services/asbestosClearanceService");
        const clearanceId = report.id || report.data?.id || report.data?._id;
        if (!clearanceId) {
          showSnackbar("Could not determine clearance ID for revise.", "error");
          return;
        }

        const res = await asbestosClearanceService.reviseReport(clearanceId, payload);
        if (res?.notificationWarning) showSnackbar(res.notificationWarning, "warning");
        const isEnclosure = report.type === "enclosure_certificate";
        showSnackbar(
          res.data?.message ||
            res.message ||
            (isEnclosure
              ? "Enclosure certificate reopened for editing. The removal job is back in progress — re-authorise when ready."
              : "Clearance report reopened for editing. The removal job is back in progress — re-authorise when ready."),
          "success",
        );

        await checkAvailableCategories();
        loadReports();
      } else if (report.type === "fibre_id" || report.type === "fibre_count") {
        const { clientSuppliedJobsService } =
          await import("../../services/api");

        const jobId = report.data._id || report.data.id || report.id;
        if (!jobId) {
          showSnackbar("Could not determine job ID for revise.", "error");
          return;
        }

        const res = await clientSuppliedJobsService.reviseReport(jobId, payload);
        if (res.data?.notificationWarning) {
          showSnackbar(res.data.notificationWarning, "warning");
        }
        const jobTypeLabel =
          report.type === "fibre_count" ? "Fibre Count" : "Fibre ID";

        showSnackbar(
          res.data?.message ||
            `${jobTypeLabel} report reopened for editing. The job is back on the Fibre ID jobs list — re-authorise when ready.`,
          "success",
        );

        await checkAvailableCategories();
        loadReports();
      } else if (report.type === "asbestos_assessment") {
        const { asbestosAssessmentService } = await import("../../services/api");
        const assessmentId =
          report.id || report.data?.id || report.data?._id;
        if (!assessmentId) {
          showSnackbar("Could not determine assessment ID for revise.", "error");
          return;
        }
        const res = await asbestosAssessmentService.reviseAsbestosAssessmentReport(
          assessmentId,
          payload,
        );
        if (res?.notificationWarning) showSnackbar(res.notificationWarning, "warning");
        const revisedJobType =
          res?.job?.jobType ||
          res.data?.job?.jobType ||
          report.data?.jobType ||
          (report.data?.description?.includes("Residential")
            ? "residential-asbestos"
            : null);
        const isResidential = revisedJobType === "residential-asbestos";
        try {
          sessionStorage.removeItem("residentialAsbestosJobsCache");
          sessionStorage.removeItem("asbestosAssessmentJobsCache");
        } catch (_) {
          /* ignore */
        }
        showSnackbar(
          res?.message ||
            res.data?.message ||
            (isResidential
              ? "Assessment report reset for editing. Open the job from Surveys → Residential Asbestos Assessments to revise and re-authorise."
              : "Assessment report reset for editing. Open the job from Surveys → Asbestos Assessment to revise and re-authorise."),
          "success",
        );
        await checkAvailableCategories();
        loadReports();
      } else if (report.type === "mycometer") {
        const { mycometerJobsService } = await import("../../services/api");
        const jobId = report.jobId || report.data?.jobId;
        if (!jobId) {
          setRevisionError({
            code: "REPORT_ID",
            message: "Could not determine which Mycometer report to revise.",
            detail: "The report is still authorised and the revision number has not changed.",
            report,
          });
          return;
        }
        const res = await mycometerJobsService.reviseReport(jobId, payload);
        if (res.data?.notificationWarning) {
          showSnackbar(res.data.notificationWarning, "warning");
        }
        showSnackbar(
          res.data?.message ||
            "Mycometer report reopened for editing. Re-authorise when ready.",
          "success",
        );
        await checkAvailableCategories();
        loadReports();
      } else {
        setRevisionError({
          code: "UNSUPPORTED",
          message: "This report cannot be revised from here.",
          report,
        });
        return;
      }
      closeReviseDialog();
    } catch (error) {
      console.error("Error revising report:", error);
      setRevisionError(buildRevisionError(error, report));
    } finally {
      setRevising(false);
    }
  };

  const cancelReviseReport = () => {
    if (revising) return;
    closeReviseDialog();
  };

  // Handle COC view
  const handleViewCOC = async (report) => {
    try {
      // Get COC from report data or fetch full job data
      let chainOfCustody = report.chainOfCustody || report.data?.chainOfCustody;

      // If COC not in report data, fetch the full job
      if (!chainOfCustody) {
        const jobId = report.id || report.data?.id || report.data?._id;
        const jobResponse = await clientSuppliedJobsService.getById(jobId);
        chainOfCustody = jobResponse.data?.chainOfCustody;
      }

      // Support both legacy single object and new array-based COC storage.
      const cocItems = Array.isArray(chainOfCustody)
        ? chainOfCustody
        : chainOfCustody
          ? [chainOfCustody]
          : [];
      const selectedItem = [...cocItems].reverse().find((item) => item?.data);

      if (!selectedItem) {
        showSnackbar(
          "No Chain of Custody document available for this report",
          "info",
        );
        return;
      }

      setSelectedCOC(selectedItem);
      setCocDialogOpen(true);
    } catch (error) {
      console.error("Error loading COC:", error);
      showSnackbar("Failed to load Chain of Custody document", "error");
    }
  };

  // Handle COC download
  const handleDownloadCOC = () => {
    if (!selectedCOC?.data) return;

    try {
      // Convert base64 to blob
      const byteString = atob(selectedCOC.data.split(",")[1]);
      const mimeString = selectedCOC.data
        .split(",")[0]
        .split(":")[1]
        .split(";")[0];
      const ab = new ArrayBuffer(byteString.length);
      const ia = new Uint8Array(ab);
      for (let i = 0; i < byteString.length; i++) {
        ia[i] = byteString.charCodeAt(i);
      }
      const blob = new Blob([ab], { type: mimeString });

      // Create download link
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = selectedCOC.fileName || "chain-of-custody.pdf";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Error downloading COC:", error);
      showSnackbar("Failed to download Chain of Custody document", "error");
    }
  };

  // Handle report upload
  const handleUploadReport = async () => {
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", uploadForm.file);
      formData.append("reportType", uploadForm.reportType);
      formData.append("reportDate", uploadForm.reportDate);
      formData.append("description", uploadForm.description);
      formData.append("projectId", projectId);

      // Add type-specific fields
      if (uploadForm.reportType === "clearance") {
        formData.append("asbestosRemovalist", uploadForm.asbestosRemovalist);
      }

      const response = await fetch(
        `${
          process.env.REACT_APP_API_URL || "http://localhost:5000/api"
        }/uploaded-reports/upload`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${localStorage.getItem("token")}`,
          },
          body: formData,
        },
      );

      if (!response.ok) {
        throw new Error("Failed to upload report");
      }

      await response.json();

      showSnackbar("Report uploaded successfully", "success");

      // Close dialog and reset form
      setUploadDialogOpen(false);
      setUploadForm({
        reportType: "",
        reportDate: getTodayInSydney(),
        description: "",
        asbestosRemovalist: "",
        file: null,
      });

      // Refresh available categories and reports
      await checkAvailableCategories();
      if (selectedCategory) {
        await loadReports();
      }
    } catch (error) {
      console.error("Error uploading report:", error);
      showSnackbar("Failed to upload report. Please try again.", "error");
    } finally {
      setUploading(false);
    }
  };

  // Determine where user came from based on location state
  const navigationSource = location.state?.from;
  const cameFromProjects = navigationSource === "projects";
  const cameFromProjectInfo = navigationSource === "project-info";
  const backPath = cameFromProjects
    ? "/projects"
    : cameFromProjectInfo
      ? `/projects/${location.state?.projectId || projectId}`
      : "/reports";
  const backText = cameFromProjects
    ? "Back to Projects"
    : cameFromProjectInfo
      ? "Back to Project Information"
      : "Back to Reports";

  const handleBackNavigation = () => {
    if (cameFromProjects) {
      navigate("/projects", {
        state: location.state?.projectsPagination
          ? { paginationModel: location.state.projectsPagination }
          : undefined,
      });
      return;
    }
    if (cameFromProjectInfo) {
      navigate(`/projects/${location.state?.projectId || projectId}`, {
        state: location.state?.projectsPagination
          ? {
              from: "projects",
              projectsPagination: location.state.projectsPagination,
            }
          : undefined,
      });
      return;
    }
    navigate(backPath);
  };

  return (
    <Box sx={{ p: 3, px: { xs: 1.5, sm: 3 } }}>
      {/* Header */}
      <Box sx={{ mb: 4 }}>
        <Button
          startIcon={<ArrowBackIcon />}
          onClick={handleBackNavigation}
          sx={{ mb: 2 }}
        >
          {backText}
        </Button>

        <Box
          sx={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
          }}
        >
          <Box sx={{ flex: 1 }}>
            <Typography variant="h4" gutterBottom>
              Reports for {project?.projectID}: {project?.name || "Loading..."}
            </Typography>
            {project?.client && (
              <Typography variant="h6" color="text.secondary" sx={{ mb: 2 }}>
                Client:{" "}
                {typeof project.client === "object"
                  ? project.client.name
                  : project.client}
              </Typography>
            )}

            {/* Project Status Section */}
            {project && (
              <Box
                sx={{ display: "flex", alignItems: "center", gap: 2, mt: 2 }}
              >
                <Typography variant="body1" sx={{ fontWeight: "medium" }}>
                  Project Status:
                </Typography>

                {isEditingStatus ? (
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                    <FormControl size="small" sx={{ minWidth: 200 }}>
                      <Select
                        value={newStatus}
                        onChange={(e) => setNewStatus(e.target.value)}
                        disabled={statusUpdateLoading}
                      >
                        {allStatuses.map((status) => (
                          <MenuItem key={status} value={status}>
                            <Box
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                gap: 1,
                              }}
                            >
                              <Box
                                sx={{
                                  width: 12,
                                  height: 12,
                                  borderRadius: "50%",
                                  backgroundColor:
                                    statusColors[status] || "#1976d2",
                                }}
                              />
                              {status}
                            </Box>
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>

                    <Button
                      size="small"
                      startIcon={
                        statusUpdateLoading ? (
                          <CircularProgress size={16} />
                        ) : (
                          <SaveIcon />
                        )
                      }
                      onClick={handleStatusUpdate}
                      disabled={statusUpdateLoading}
                      color="primary"
                    >
                      Save
                    </Button>

                    <Button
                      size="small"
                      startIcon={<CancelIcon />}
                      onClick={handleStatusEditCancel}
                      disabled={statusUpdateLoading}
                      color="secondary"
                    >
                      Cancel
                    </Button>
                  </Box>
                ) : (
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                    <Chip
                      label={project.status || "No Status"}
                      sx={{
                        backgroundColor:
                          statusColors[project.status] || "#1976d2",
                        color: "white",
                        fontWeight: "medium",
                      }}
                    />
                    {isAdmin && (
                      <Button
                        size="small"
                        startIcon={<EditIcon />}
                        onClick={() => setIsEditingStatus(true)}
                        sx={{ ml: 1 }}
                      >
                        Edit
                      </Button>
                    )}
                  </Box>
                )}
              </Box>
            )}
          </Box>

          <Box sx={{ display: "flex", gap: 2, ml: 2 }}>
            {isAdmin && (
              <Button
                component={Link}
                to={
                  projectId
                    ? `/reports/project/${projectId}/archived-data`
                    : "/reports/archived-data"
                }
                variant="outlined"
                startIcon={<ArchiveIcon />}
              >
                Deleted Data
              </Button>
            )}
            <Button
              variant="outlined"
              startIcon={<UploadIcon />}
              onClick={() => setUploadDialogOpen(true)}
            >
              Upload Report
            </Button>
            <Button
              variant="outlined"
              startIcon={<AssessmentIcon />}
              onClick={() => setLogModalOpen(true)}
            >
              View Project Log
            </Button>
          </Box>
        </Box>
      </Box>

      {/* Error Display */}
      {error && (
        <Alert severity="error" sx={{ mb: 3 }}>
          {error}
        </Alert>
      )}

      {/* Categories or Reports List */}
      {checkingReports ? (
        <Box sx={{ display: "flex", justifyContent: "center", p: 4 }}>
          <CircularProgress />
        </Box>
      ) : !selectedCategory ? (
        availableCategories.length > 0 ? (
          <ReportCategories
            onCategorySelect={setSelectedCategory}
            selectedProjectId={projectId}
            availableCategories={availableCategories}
          />
        ) : (
          <Box sx={{ textAlign: "center", p: 4 }}>
            <Typography variant="h5" gutterBottom>
              No Reports Available
            </Typography>
          </Box>
        )
      ) : (
        <>
          <Button onClick={() => setSelectedCategory(null)} sx={{ mb: 3 }}>
            Back to Categories
          </Button>
          <ReportsList
            reports={reports}
            loading={loading}
            error={error}
            category={selectedCategory}
            onDownload={handleDownloadReport}
            onViewImages={handleOpenReportImages}
            onRevise={handleReviseReport}
            onViewHistory={(report) =>
              setHistoryDialog({ open: true, report })
            }
            onViewCOC={handleViewCOC}
            onExportCSV={handleExportCSV}
            onDelete={handleDeleteUploadedReport}
            onRowClick={handleOpenReportSummary}
            processingReport={processingReport}
          />
        </>
      )}

      {/* Project Log Modal */}
      {logModalOpen && (
        <ProjectLogModalWrapper
          open={logModalOpen}
          onClose={() => setLogModalOpen(false)}
          project={project}
        />
      )}

      <Dialog
        open={reportImagesDialog.open}
        onClose={() =>
          setReportImagesDialog({
            open: false,
            loading: false,
            report: null,
            images: [],
          })
        }
        maxWidth="md"
        fullWidth
      >
        <DialogTitle>
          Report Images
          {reportImagesDialog.report ? ` (${reportImagesDialog.report.description})` : ""}
        </DialogTitle>
        <DialogContent>
          {reportImagesDialog.loading ? (
            <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}>
              <CircularProgress />
            </Box>
          ) : reportImagesDialog.images.length === 0 ? (
            <Typography color="text.secondary">No images found for this report.</Typography>
          ) : (
            <ImageList cols={3} gap={12}>
              {reportImagesDialog.images.map((image, index) => (
                <ImageListItem key={image.id || index}>
                  <img
                    src={image.data}
                    alt={image.label || `Report image ${index + 1}`}
                    loading="lazy"
                    style={{ borderRadius: 8, maxHeight: 180, objectFit: "cover" }}
                  />
                  <Box
                    sx={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      mt: 0.5,
                      gap: 1,
                    }}
                  >
                    <Typography
                      variant="caption"
                      sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                      title={image.label}
                    >
                      {image.label || `Image ${index + 1}`}
                    </Typography>
                    <Box sx={{ display: "flex", gap: 0.5 }}>
                      <IconButton
                        size="small"
                        color="primary"
                        onClick={() =>
                          handleDownloadSingleReportImage(image, index, "full")
                        }
                        title="Download full resolution"
                      >
                        <HdIcon fontSize="small" />
                      </IconButton>
                      <IconButton
                        size="small"
                        color="secondary"
                        onClick={() =>
                          handleDownloadSingleReportImage(
                            image,
                            index,
                            "compressed",
                          )
                        }
                        title="Download compressed"
                      >
                        <DownloadIcon fontSize="small" />
                      </IconButton>
                    </Box>
                  </Box>
                </ImageListItem>
              ))}
            </ImageList>
          )}
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() =>
              setReportImagesDialog({
                open: false,
                loading: false,
                report: null,
                images: [],
              })
            }
          >
            Close
          </Button>
          <Button
            variant="contained"
            startIcon={<HdIcon />}
            disabled={!reportImagesDialog.images.some((img) => img.fullResolutionData)}
            onClick={() => handleDownloadAllReportImages("full")}
          >
            Download All Full
          </Button>
          <Button
            variant="contained"
            startIcon={<DownloadIcon />}
            disabled={!reportImagesDialog.images.some((img) => img.data)}
            onClick={() => handleDownloadAllReportImages("compressed")}
          >
            Download All Compressed
          </Button>
        </DialogActions>
      </Dialog>

      <ReportRevisionDialogs
        reviseOpen={reviseDialog.open}
        historyOpen={historyDialog.open}
        report={reviseDialog.open ? reviseDialog.report : historyDialog.report}
        isAdmin={isAdmin}
        reason={revisionReason}
        onReasonChange={(value) => {
          setRevisionReason(value);
          if (revisionError?.code === "REASON_REQUIRED") setRevisionError(null);
        }}
        error={revisionError}
        revising={revising}
        onCloseRevise={cancelReviseReport}
        onCloseHistory={() => setHistoryDialog({ open: false, report: null })}
        onConfirm={() => confirmReviseReport()}
        onInformal={() => confirmReviseReport({ informal: true })}
      />

      <Dialog
        open={deleteUploadedDialog.open}
        onClose={cancelDeleteUploadedReport}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Delete uploaded report</DialogTitle>
        <DialogContent>
          <DialogContentText>
            This permanently removes{" "}
            {deleteUploadedDialog.report?.description ||
              deleteUploadedDialog.report?.data?.originalFileName ||
              "this uploaded file"}{" "}
            from the project.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={cancelDeleteUploadedReport} disabled={deletingUploaded}>
            Cancel
          </Button>
          <Button
            onClick={confirmDeleteUploadedReport}
            color="error"
            variant="contained"
            disabled={deletingUploaded}
          >
            {deletingUploaded ? "Deleting..." : "Delete"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Upload Report Dialog */}
      <Dialog
        open={uploadDialogOpen}
        onClose={() => setUploadDialogOpen(false)}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle>Upload Report</DialogTitle>
        <DialogContent>
          <Grid container spacing={3} sx={{ mt: 1 }}>
            <Grid item xs={12}>
              <FormControl fullWidth required>
                <InputLabel>Report Type</InputLabel>
                <Select
                  value={uploadForm.reportType}
                  onChange={(e) =>
                    setUploadForm({ ...uploadForm, reportType: e.target.value })
                  }
                  label="Report Type"
                >
                  <MenuItem value="asbestos-assessment">
                    Asbestos Assessment Report
                  </MenuItem>
                  <MenuItem value="asbestos-removal-jobs">
                    Asbestos Removal Report
                  </MenuItem>
                  <MenuItem value="clearance">
                    Asbestos Clearance Report
                  </MenuItem>
                  <MenuItem value="fibre-id">Fibre ID Analysis Report</MenuItem>
                  <MenuItem value="fibre-count">
                    Fibre Count Analysis Report
                  </MenuItem>
                  <MenuItem value="other">Other Report</MenuItem>
                </Select>
              </FormControl>
            </Grid>

            <Grid item xs={12}>
              <TextField
                fullWidth
                label="Report Date"
                type="date"
                value={uploadForm.reportDate}
                onChange={(e) =>
                  setUploadForm({ ...uploadForm, reportDate: e.target.value })
                }
                InputLabelProps={{ shrink: true }}
                required
              />
            </Grid>

            <Grid item xs={12}>
              <TextField
                fullWidth
                label="Description"
                multiline
                rows={3}
                value={uploadForm.description}
                onChange={(e) =>
                  setUploadForm({ ...uploadForm, description: e.target.value })
                }
                placeholder="Enter a description of the report..."
              />
            </Grid>

            {uploadForm.reportType === "clearance" && (
              <Grid item xs={12}>
                <TextField
                  fullWidth
                  label="Asbestos Removalist"
                  value={uploadForm.asbestosRemovalist}
                  onChange={(e) =>
                    setUploadForm({
                      ...uploadForm,
                      asbestosRemovalist: e.target.value,
                    })
                  }
                  placeholder="Name of the asbestos removalist company"
                />
              </Grid>
            )}

            <Grid item xs={12}>
              <Button
                variant="outlined"
                component="label"
                fullWidth
                sx={{ py: 2 }}
              >
                {uploadForm.file
                  ? uploadForm.file.name
                  : "Choose File to Upload"}
                <input
                  type="file"
                  hidden
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png"
                  onChange={(e) =>
                    setUploadForm({
                      ...uploadForm,
                      file: e.target.files[0],
                    })
                  }
                />
              </Button>
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setUploadDialogOpen(false);
              setUploadForm({
                reportType: "",
                reportDate: new Date().toISOString().split("T")[0],
                description: "",
                asbestosRemovalist: "",
                file: null,
              });
            }}
            disabled={uploading}
          >
            Cancel
          </Button>
          <Button
            onClick={handleUploadReport}
            variant="contained"
            disabled={
              uploading ||
              !uploadForm.reportType ||
              !uploadForm.reportDate ||
              !uploadForm.file
            }
            startIcon={
              uploading ? <CircularProgress size={20} /> : <UploadIcon />
            }
          >
            {uploading ? "Uploading..." : "Upload Report"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* COC View Dialog */}
      <Dialog
        open={cocDialogOpen}
        onClose={() => setCocDialogOpen(false)}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle>
          <Box
            sx={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Typography variant="h6">Chain of Custody</Typography>
            <IconButton onClick={() => setCocDialogOpen(false)}>
              <CloseIcon />
            </IconButton>
          </Box>
        </DialogTitle>
        <DialogContent>
          {selectedCOC && (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                File: {selectedCOC.fileName}
              </Typography>
              {selectedCOC.uploadedAt && (
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ mb: 2 }}
                >
                  Uploaded: {new Date(selectedCOC.uploadedAt).toLocaleString()}
                </Typography>
              )}

              <Box sx={{ display: "flex", gap: 2, mb: 2 }}>
                <Button
                  variant="outlined"
                  startIcon={<DownloadIcon />}
                  onClick={handleDownloadCOC}
                >
                  Download
                </Button>
              </Box>

              {/* Preview COC if it's an image */}
              {selectedCOC.fileType?.startsWith("image/") && (
                <Box
                  sx={{
                    border: "1px solid #ddd",
                    borderRadius: 1,
                    overflow: "hidden",
                    maxHeight: "500px",
                    display: "flex",
                    justifyContent: "center",
                    alignItems: "center",
                    backgroundColor: "#f5f5f5",
                    cursor: "pointer",
                    "&:hover": {
                      opacity: 0.9,
                    },
                  }}
                  onClick={() => setCocFullScreenOpen(true)}
                  title="Click to view full size"
                >
                  <img
                    src={selectedCOC.data}
                    alt="Chain of Custody"
                    style={{
                      maxHeight: "500px",
                      maxWidth: "100%",
                      objectFit: "contain",
                      display: "block",
                    }}
                  />
                </Box>
              )}

              {/* Show PDF icon for PDFs */}
              {selectedCOC.fileType === "application/pdf" && (
                <Box
                  sx={{
                    border: "1px solid #ddd",
                    borderRadius: 1,
                    p: 4,
                    textAlign: "center",
                    backgroundColor: "#f5f5f5",
                  }}
                >
                  <DownloadIcon
                    sx={{ fontSize: 48, color: "text.secondary", mb: 2 }}
                  />
                  <Typography variant="body1" color="text.secondary">
                    PDF Document
                  </Typography>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ mt: 1 }}
                  >
                    Click Download to view
                  </Typography>
                </Box>
              )}
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCocDialogOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>

      {/* Full Screen COC Viewer */}
      <Dialog
        open={cocFullScreenOpen}
        onClose={() => setCocFullScreenOpen(false)}
        maxWidth="lg"
        fullWidth
        fullScreen
      >
        <DialogTitle>
          <Box
            sx={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Typography variant="h6">
              Chain of Custody - {selectedCOC?.fileName}
            </Typography>
            <IconButton onClick={() => setCocFullScreenOpen(false)}>
              <CloseIcon />
            </IconButton>
          </Box>
        </DialogTitle>
        <DialogContent>
          {selectedCOC?.fileType?.startsWith("image/") && (
            <Box
              sx={{
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                minHeight: "80vh",
                backgroundColor: "#000",
              }}
            >
              <img
                src={selectedCOC.data}
                alt="Chain of Custody"
                style={{
                  maxHeight: "90vh",
                  maxWidth: "100%",
                  objectFit: "contain",
                }}
              />
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCocFullScreenOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>

      <ReviewingJobsDialog
        open={statusUpdateLoading && isClosingProjectStatus(newStatus)}
      />

      <OpenJobsDialog
        open={openJobsDialog.open}
        targetStatus={openJobsDialog.targetStatus}
        openJobs={openJobsDialog.openJobs}
        onClose={() =>
          setOpenJobsDialog({ open: false, targetStatus: "", openJobs: [] })
        }
      />
    </Box>
  );
};

export default ProjectReports;
