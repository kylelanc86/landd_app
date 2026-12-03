import React, { useEffect, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import AddIcon from "@mui/icons-material/Add";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useSnackbar } from "../../context/SnackbarContext";
import { projectService } from "../../services/api";
import projectSwmsService from "../../services/projectSwmsService";
import downloadSwmsPdf from "../../utils/generateSwmsPdf";

const GREEN = "#1f7a3a";

const blankSwms = {
  categoryIds: [],
  workingAtHeights: false,
  confinedSpaces: false,
  preparedBy: "",
  equipment: "",
  highRiskActivities: [],
  ppe: [],
  items: [],
  siteItems: [],
};

const statusLabel = (status) => (status === "finalised" ? "Finalised" : "In development");

const ProjectSwmsList = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { showSnackbar } = useSnackbar();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [project, setProject] = useState(null);
  const [swms, setSwms] = useState(null);
  const [busy, setBusy] = useState("");

  const goToProject = () => navigate(`/projects/${id}`, { state: location.state });
  const openForm = () => navigate(`/projects/${id}/swms/form`, { state: location.state });

  const load = async () => {
    try {
      setLoading(true);
      setLoadError("");
      const [projectResponse, swmsResponse] = await Promise.all([
        projectService.getById(id),
        projectSwmsService.getByProject(id),
      ]);
      setProject(projectResponse.data);
      setSwms(swmsResponse.data?.exists ? swmsResponse.data : null);
    } catch (error) {
      console.error("Error loading project SWMS list:", error);
      setLoadError(error.response?.data?.message || "Failed to load SWMS");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const finalised = swms?.status === "finalised";

  const createSwms = async () => {
    try {
      setBusy("create");
      await projectSwmsService.save(id, blankSwms);
      openForm();
    } catch (error) {
      showSnackbar(error.response?.data?.message || "Failed to create the SWMS", "error");
    } finally {
      setBusy("");
    }
  };

  const downloadPdf = async () => {
    try {
      setBusy("pdf");
      const response = await projectSwmsService.getByProject(id);
      await downloadSwmsPdf({ project, swms: response.data });
    } catch (error) {
      console.error("Error creating SWMS PDF:", error);
      showSnackbar(error.response?.data?.message || "Failed to create the PDF", "error");
    } finally {
      setBusy("");
    }
  };

  return (
    <Box m="20px">
      <Button startIcon={<ArrowBackIcon />} onClick={goToProject} sx={{ mb: 2 }}>
        Back to Project
      </Button>
      <Box
        display="flex"
        justifyContent="space-between"
        alignItems="flex-end"
        gap={2}
        flexWrap="wrap"
        mb={2}
      >
        <Box>
          <Typography variant="h4">SWMS</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {project?.projectID || project?.name || "SWMS created for this project"}
          </Typography>
        </Box>
        {!loading && !loadError && !swms ? (
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={createSwms}
            disabled={busy === "create"}
            sx={{ backgroundColor: "#1976d2", "&:hover": { backgroundColor: "#1565c0" } }}
          >
            {busy === "create" ? "Creating..." : "Create SWMS"}
          </Button>
        ) : null}
      </Box>

      {loading ? (
        <Box display="flex" justifyContent="center" py={8}>
          <CircularProgress />
        </Box>
      ) : loadError ? (
        <Paper sx={{ p: 3 }}>
          <Typography sx={{ mb: 2 }}>{loadError}</Typography>
          <Button variant="contained" onClick={load}>
            Try again
          </Button>
        </Paper>
      ) : (
        <Paper sx={{ p: 2.5 }}>
          {!swms ? (
            <Typography color="text.secondary">No SWMS has been created for this project yet.</Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow sx={{ "&:hover": { backgroundColor: "transparent" } }}>
                    <TableCell>SWMS categories</TableCell>
                    <TableCell sx={{ width: 160 }}>Status</TableCell>
                    <TableCell sx={{ width: 220 }}>Signed in</TableCell>
                    <TableCell align="right" sx={{ width: 320 }}>Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  <TableRow>
                    <TableCell>
                      {swms.categoryNames?.length ? swms.categoryNames.join(", ") : "None selected"}
                    </TableCell>
                    <TableCell>
                      <Chip
                        size="small"
                        label={statusLabel(swms.status)}
                        sx={
                          finalised
                            ? { backgroundColor: GREEN, color: "#fff", fontWeight: 700 }
                            : { fontWeight: 700 }
                        }
                      />
                    </TableCell>
                    <TableCell>
                      {swms.signatures?.length ? (
                        <Box display="flex" flexWrap="wrap" gap={0.5}>
                          {swms.signatures.map((entry) => {
                            const name = [entry.firstName, entry.lastName].filter(Boolean).join(" ");
                            return (
                              <Tooltip key={entry.userId} title={name || "Signed user"}>
                                <Chip size="small" label={entry.initials} />
                              </Tooltip>
                            );
                          })}
                        </Box>
                      ) : (
                        <Typography variant="body2" color="text.secondary">
                          No signatures yet
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell align="right">
                      <Box display="flex" justifyContent="flex-end" flexWrap="wrap" gap={1}>
                        <Button size="small" variant="outlined" onClick={openForm}>
                          Review
                        </Button>
                        {finalised ? (
                          <Button
                            size="small"
                            variant="contained"
                            onClick={downloadPdf}
                            disabled={busy === "pdf"}
                            sx={{ backgroundColor: GREEN, "&:hover": { backgroundColor: "#176232" } }}
                          >
                            {busy === "pdf" ? "Creating..." : "PDF"}
                          </Button>
                        ) : null}
                      </Box>
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Paper>
      )}

    </Box>
  );
};

export default ProjectSwmsList;
