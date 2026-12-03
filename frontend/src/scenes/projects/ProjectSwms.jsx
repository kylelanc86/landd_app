import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Paper,
  TextField,
  Typography,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useSnackbar } from "../../context/SnackbarContext";
import { useAuth } from "../../context/AuthContext";
import { projectService, userService } from "../../services/api";
import swmsCategoryService from "../../services/swmsCategoryService";
import projectSwmsService from "../../services/projectSwmsService";
import {
  HIGH_RISK_ACTIVITIES,
  PPE_OPTIONS,
  REQUIRED_PPE,
  TASK_SPECIFIC_PPE,
  hazardTypesFromCategories,
} from "../../data/swmsOptions";
import SwmsItemTable from "../../components/swms/SwmsItemTable";

const GREEN = "#1f7a3a";

const BackButton = ({ onClick }) => (
  <Button startIcon={<ArrowBackIcon />} onClick={onClick} sx={{ mb: 2 }}>
    Back to SWMS
  </Button>
);

const blankItem = () => ({
  key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  categoryId: "",
  sourceItemId: "",
  procedure: "",
  hazard: "",
  beforeProbability: "",
  beforeSeverity: "",
  control: "",
  afterProbability: "",
  afterSeverity: "",
  responsibility: "",
});

const itemFromTemplate = (category, item) => ({
  key: `${category._id}-${item._id || item.itemNumber}`,
  categoryId: String(category._id),
  sourceItemId: item._id ? String(item._id) : "",
  procedure: item.procedure || item.text || "",
  hazard: item.hazard || "",
  beforeProbability: item.riskBefore?.probability ? String(item.riskBefore.probability) : "",
  beforeSeverity: item.riskBefore?.severity ? String(item.riskBefore.severity) : "",
  control: item.control || "",
  afterProbability: item.riskAfter?.probability ? String(item.riskAfter.probability) : "",
  afterSeverity: item.riskAfter?.severity ? String(item.riskAfter.severity) : "",
  responsibility: item.responsibility || "",
});

const itemFromApi = (item) => ({
  key: item._id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  categoryId: item.categoryId || "",
  sourceItemId: item.sourceItemId || "",
  procedure: item.procedure || "",
  hazard: item.hazard || "",
  beforeProbability: item.riskBefore?.probability ? String(item.riskBefore.probability) : "",
  beforeSeverity: item.riskBefore?.severity ? String(item.riskBefore.severity) : "",
  control: item.control || "",
  afterProbability: item.riskAfter?.probability ? String(item.riskAfter.probability) : "",
  afterSeverity: item.riskAfter?.severity ? String(item.riskAfter.severity) : "",
  responsibility: item.responsibility || "",
});

const toItemPayload = (item) => ({
  categoryId: item.categoryId,
  sourceItemId: item.sourceItemId,
  procedure: item.procedure,
  hazard: item.hazard,
  riskBefore: {
    probability: item.beforeProbability,
    severity: item.beforeSeverity,
  },
  control: item.control,
  riskAfter: {
    probability: item.afterProbability,
    severity: item.afterSeverity,
  },
  responsibility: item.responsibility,
});

const toSavePayload = (form) => ({
  categoryIds: form.categoryIds,
  workingAtHeights: form.workingAtHeights,
  confinedSpaces: form.confinedSpaces,
  preparedBy: form.preparedBy,
  equipment: form.equipment,
  highRiskActivities: form.highRiskActivities,
  ppe: form.ppe,
  items: form.items.map(toItemPayload),
  siteItems: form.siteItems.map(toItemPayload),
});

const orderedSelection = (selected, catalogue) =>
  catalogue.filter((item) => selected.has(item));

const addCategory = (form, category) => {
  const id = String(category._id);
  if (form.categoryIds.includes(id)) return form;
  const activities = new Set(form.highRiskActivities);
  (category.highRiskActivities || []).forEach((activity) => activities.add(activity));
  const ppe = new Set(form.ppe);
  (category.ppe || []).forEach((item) => ppe.add(item));
  return {
    ...form,
    categoryIds: [...form.categoryIds, id],
    highRiskActivities: orderedSelection(activities, HIGH_RISK_ACTIVITIES),
    ppe: orderedSelection(ppe, PPE_OPTIONS),
    items: [
      ...form.items,
      ...(category.items || []).map((item) => itemFromTemplate(category, item)),
    ],
  };
};

const removeCategory = (form, category, categoryList) => {
  const id = String(category._id);
  const categoryIds = form.categoryIds.filter((value) => value !== id);
  const remaining = categoryList.filter((item) => categoryIds.includes(String(item._id)));
  const stillActivities = new Set(remaining.flatMap((item) => item.highRiskActivities || []));
  const dropActivities = new Set(
    (category.highRiskActivities || []).filter((activity) => !stillActivities.has(activity))
  );
  const stillPpe = new Set(remaining.flatMap((item) => item.ppe || []));
  const dropPpe = new Set((category.ppe || []).filter((item) => !stillPpe.has(item)));
  return {
    ...form,
    categoryIds,
    highRiskActivities: form.highRiskActivities.filter((activity) => !dropActivities.has(activity)),
    ppe: form.ppe.filter((item) => !dropPpe.has(item)),
    items: form.items.filter((item) => item.categoryId !== id),
  };
};

const emptyBase = (data = {}) => ({
  categoryIds: [],
  workingAtHeights: Boolean(data.workingAtHeights),
  confinedSpaces: Boolean(data.confinedSpaces),
  preparedBy: data.preparedBy || "",
  equipment: data.equipment || "",
  highRiskActivities: [],
  ppe: [],
  items: [],
  siteItems: (data.siteItems || []).map(itemFromApi),
});

const formFromSaved = (data) => ({
  categoryIds: (data.categoryIds || []).map(String),
  workingAtHeights: Boolean(data.workingAtHeights),
  confinedSpaces: Boolean(data.confinedSpaces),
  preparedBy: data.preparedBy || "",
  equipment: data.equipment || "",
  highRiskActivities: data.highRiskActivities || [],
  ppe: data.ppe || [],
  items: (data.items || []).map(itemFromApi),
  siteItems: (data.siteItems || []).map(itemFromApi),
});

const seedForm = (categoryIds, categoryList, base) =>
  (categoryIds || []).reduce((form, categoryId) => {
    const category = categoryList.find((item) => String(item._id) === String(categoryId));
    return category ? addCategory(form, category) : form;
  }, base);

const toggleInList = (list, value) =>
  list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

const OptionChecklist = ({ options, selected, onToggle }) => (
  <Box sx={{ display: "flex", flexDirection: "column" }}>
    {options.map((option) => (
      <FormControlLabel
        key={option}
        sx={{ alignItems: "flex-start", ml: 0, mr: 0, py: 0.25 }}
        control={
          <Checkbox
            size="small"
            checked={selected.includes(option)}
            onChange={() => onToggle(option)}
            sx={{ pt: 0.25 }}
          />
        }
        label={
          <Typography variant="body2" sx={{ pt: 0.4 }}>
            {option}
          </Typography>
        }
      />
    ))}
  </Box>
);

const Section = ({ title, description, action, children }) => (
  <Paper sx={{ p: 2.5, mb: 2 }}>
    <Box
      display="flex"
      justifyContent="space-between"
      alignItems="center"
      gap={2}
      mb={description ? 0 : 2}
    >
      <Typography variant="h5">{title}</Typography>
      {action}
    </Box>
    {description ? (
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
        {description}
      </Typography>
    ) : null}
    {children}
  </Paper>
);

const ProjectSwmsBuilder = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { showSnackbar } = useSnackbar();
  const { currentUser } = useAuth();
  const saveRequest = useRef(0);
  const skipSave = useRef(true);
  const statusRef = useRef("in_development");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [project, setProject] = useState(null);
  const [categories, setCategories] = useState([]);
  const [userNames, setUserNames] = useState([]);
  const [form, setForm] = useState(null);
  const [saveState, setSaveState] = useState("saved");
  const [status, setStatus] = useState("in_development");
  const [signatures, setSignatures] = useState([]);
  const [actionBusy, setActionBusy] = useState("");
  const [confirmFinalise, setConfirmFinalise] = useState(false);
  const [activityDialogOpen, setActivityDialogOpen] = useState(false);
  const [activityDraft, setActivityDraft] = useState([]);

  const goBack = () => navigate(`/projects/${id}/swms`, { state: location.state });

  const load = async () => {
    try {
      skipSave.current = true;
      setLoading(true);
      setLoadError("");
      const [projectResponse, categoryResponse, swmsResponse] = await Promise.all([
        projectService.getById(id),
        swmsCategoryService.getAll(),
        projectSwmsService.getByProject(id),
      ]);
      const categoryList = categoryResponse.data || [];
      const saved = swmsResponse.data || {};
      const nextForm = saved.formSaved
        ? formFromSaved(saved)
        : seedForm(saved.categoryIds, categoryList, emptyBase(saved));
      setProject(projectResponse.data);
      setCategories(categoryList);
      setForm(nextForm);
      setStatus(saved.status === "finalised" ? "finalised" : "in_development");
      setSignatures(saved.signatures || []);

      try {
        const usersResponse = await userService.getAll();
        const seen = new Set();
        const names = (usersResponse.data || [])
          .map((user) => [user.firstName, user.lastName].filter(Boolean).join(" ").trim())
          .filter((name) => {
            if (!name || seen.has(name.toLowerCase())) return false;
            seen.add(name.toLowerCase());
            return true;
          })
          .sort((left, right) => left.localeCompare(right));
        setUserNames(names);
      } catch (userError) {
        console.error("Error loading users for SWMS:", userError);
        setUserNames([]);
      }
    } catch (error) {
      console.error("Error loading project SWMS:", error);
      setLoadError(error.response?.data?.message || "Failed to load the SWMS");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (loading || !form) return undefined;
    if (skipSave.current) {
      skipSave.current = false;
      return undefined;
    }

    const snapshot = form;
    const handle = setTimeout(async () => {
      const requestId = ++saveRequest.current;
      setSaveState("saving");
      try {
        const response = await projectSwmsService.save(id, toSavePayload(snapshot));
        if (requestId !== saveRequest.current) return;
        if (statusRef.current === "finalised") {
          setSignatures(response.data?.signatures || []);
        }
        setSaveState("saved");
      } catch (error) {
        if (requestId !== saveRequest.current) return;
        console.error("Error saving project SWMS:", error);
        setSaveState("error");
        showSnackbar(
          error.response?.data?.message || "Failed to save the SWMS",
          "error"
        );
      }
    }, 600);

    return () => clearTimeout(handle);
    // showSnackbar is recreated when the snackbar opens, so it stays out of the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, loading, id]);

  const update = (changes) => {
    setForm((current) => {
      if (!current) return current;
      const changed = Object.keys(changes).some((key) => current[key] !== changes[key]);
      if (!changed) return current;
      return { ...current, ...changes };
    });
  };

  const projectHazards = useMemo(
    () => hazardTypesFromCategories(project?.categories || []),
    [project]
  );

  const matchesProject = (category) => {
    const hazards = category.hazardTypes?.length
      ? category.hazardTypes
      : category.workTypes || [];
    return hazards.some((hazard) => projectHazards.has(hazard));
  };

  const orderedCategories = useMemo(() => {
    return [...categories].sort((left, right) => {
      const leftMatch = matchesProject(left) ? 0 : 1;
      const rightMatch = matchesProject(right) ? 0 : 1;
      if (leftMatch !== rightMatch) return leftMatch - rightMatch;
      return left.name.localeCompare(right.name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, projectHazards]);

  const taskNames = useMemo(
    () => new Map(categories.map((category) => [String(category._id), category.name])),
    [categories]
  );

  const toggleCategory = (category) => {
    setForm((current) => {
      if (!current) return current;
      const selected = current.categoryIds.includes(String(category._id));
      return selected
        ? removeCategory(current, category, categories)
        : addCategory(current, category);
    });
  };

  statusRef.current = status;

  const userId = String(currentUser?._id || currentUser?.id || "");
  const hasSigned = signatures.some((entry) => entry.userId === userId);
  const finalised = status === "finalised";

  const finaliseSwms = async () => {
    try {
      setActionBusy("finalise");
      const response = await projectSwmsService.finalise(id);
      setStatus(response.data?.status === "finalised" ? "finalised" : "in_development");
      setSignatures(response.data?.signatures || []);
      setConfirmFinalise(false);
      showSnackbar("SWMS finalised", "success");
    } catch (error) {
      showSnackbar(error.response?.data?.message || "Failed to finalise the SWMS", "error");
    } finally {
      setActionBusy("");
    }
  };

  const signSwms = async () => {
    try {
      setActionBusy("sign");
      const response = await projectSwmsService.sign(id);
      setSignatures(response.data?.signatures || []);
      showSnackbar("SWMS signed", "success");
    } catch (error) {
      showSnackbar(error.response?.data?.message || "Failed to sign the SWMS", "error");
    } finally {
      setActionBusy("");
    }
  };

  const saveLabel =
    saveState === "saving"
      ? "Saving..."
      : saveState === "error"
        ? "Not saved"
        : "Saved";

  return (
    <Box m="20px">
      <BackButton onClick={goBack} />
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
            Choose the tasks for this project, then adjust the activities, PPE, and steps for this site.
          </Typography>
          {finalised ? (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              This SWMS is finalised. Editing it clears the signatures, and staff need to sign it again.
            </Typography>
          ) : null}
        </Box>
        {!loading && !loadError ? (
          <Box display="flex" alignItems="center" gap={1} flexWrap="wrap">
            <Chip
              size="small"
              label={finalised ? "Finalised" : "In development"}
              sx={finalised ? { backgroundColor: GREEN, color: "#fff", fontWeight: 700 } : { fontWeight: 700 }}
            />
            {finalised && hasSigned ? (
              <Chip size="small" label="Signed" sx={{ fontWeight: 700 }} />
            ) : null}
            {finalised && !hasSigned ? (
              <Button
                variant="contained"
                onClick={signSwms}
                disabled={actionBusy === "sign"}
                sx={{ backgroundColor: "#1976d2", "&:hover": { backgroundColor: "#1565c0" } }}
              >
                {actionBusy === "sign" ? "Signing..." : "Sign"}
              </Button>
            ) : null}
            {!finalised ? (
              <Button
                variant="contained"
                onClick={() => setConfirmFinalise(true)}
                sx={{ backgroundColor: GREEN, "&:hover": { backgroundColor: "#176232" } }}
              >
                Finalise
              </Button>
            ) : null}
            <Typography
              variant="body2"
              sx={{ color: saveState === "error" ? "error.main" : GREEN, fontWeight: 700 }}
            >
              {saveLabel}
            </Typography>
          </Box>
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
        <Box>
          <Section          >
             <Autocomplete
              freeSolo
              options={userNames}
              value={form.preparedBy}
              onChange={(event, value) =>
                update({ preparedBy: typeof value === "string" ? value : "" })
              }
              onInputChange={(event, value, reason) => {
                if (reason === "input" || reason === "clear") update({ preparedBy: value });
              }}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="SWMS prepared by"
                  placeholder="Name"
                />
              )}
              sx={{ maxWidth: 420 }}
            />
          </Section>

          <Section
            title="SWMS categories"
          >
            {orderedCategories.length === 0 ? (
              <Box>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                  No SWMS categories have been set up yet.
                </Typography>
                <Button variant="outlined" onClick={() => navigate("/admin/swms")}>
                  Set up categories
                </Button>
              </Box>
            ) : (
              <Box
                sx={{
                  display: "grid",
                  gridTemplateColumns: { xs: "1fr", md: "1fr 1fr", xl: "1fr 1fr 1fr" },
                  gap: 1,
                }}
              >
                {orderedCategories.map((category) => {
                  const selected = form.categoryIds.includes(String(category._id));
                  return (
                    <Box
                      key={category._id}
                      onClick={() => toggleCategory(category)}
                      sx={{
                        display: "flex",
                        gap: 0.5,
                        p: 1,
                        borderRadius: 1,
                        cursor: "pointer",
                        border: "1px solid",
                        borderColor: selected ? GREEN : "rgba(0,0,0,0.1)",
                        backgroundColor: selected ? "#e7f3eb" : "#fff",
                      }}
                    >
                      <Checkbox
                        size="small"
                        checked={selected}
                        tabIndex={-1}
                        sx={{
                          pointerEvents: "none",
                          color: "#6b7280",
                          "&.Mui-checked": { color: GREEN },
                        }}
                      />
                      <Box minWidth={0}>
                        <Typography sx={{ fontWeight: 700, fontSize: "0.92rem" }}>
                          {category.name}
                        </Typography>
                        <Typography variant="caption" color="text.secondary" display="block">
                          {category.highRiskActivities?.length || 0} activities · {category.ppe?.length || 0} PPE · {category.items?.length || 0} items
                        </Typography>
                        {matchesProject(category) ? (
                          <Typography variant="caption" sx={{ color: GREEN, fontWeight: 700 }}>
                            Matches this project
                          </Typography>
                        ) : null}
                      </Box>
                    </Box>
                  );
                })}
              </Box>
            )}
            <Box display="flex" flexWrap="wrap" gap={1} mb={2} mt={4}>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={form.workingAtHeights}
                    onChange={(event) => update({ workingAtHeights: event.target.checked })}
                  />
                }
                label="Working at Heights"
              />
              <FormControlLabel
                control={
                  <Checkbox
                    checked={form.confinedSpaces}
                    onChange={(event) => update({ confinedSpaces: event.target.checked })}
                  />
                }
                label="Confined Spaces"
              />
            </Box>
          </Section>

          <Section
            title="High-risk work activities"
            action={
              <Button
                type="button"
                startIcon={<AddIcon />}
                onClick={() => {
                  setActivityDraft([]);
                  setActivityDialogOpen(true);
                }}
                sx={{ flexShrink: 0 }}
              >
                Add activities
              </Button>
            }
          >
            <Box
              sx={{
                border: "1px solid rgba(0,0,0,0.12)",
                borderRadius: 1,
              }}
            >
              {form.highRiskActivities.length === 0 ? (
                <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, py: 1.25 }}>
                  No high-risk activities selected.
                </Typography>
              ) : (
                form.highRiskActivities.map((activity) => (
                  <Box
                    key={activity}
                    display="flex"
                    alignItems="flex-start"
                    gap={1}
                    sx={{
                      px: 1.5,
                      py: 0.75,
                      borderBottom: "1px solid rgba(0,0,0,0.08)",
                      "&:last-child": { borderBottom: "none" },
                    }}
                  >
                    <Typography variant="body2" sx={{ flex: 1, pt: 0.5 }}>
                      {activity}
                    </Typography>
                    <IconButton
                      type="button"
                      size="small"
                      aria-label={`Remove ${activity}`}
                      onClick={() =>
                        update({
                          highRiskActivities: form.highRiskActivities.filter(
                            (item) => item !== activity
                          ),
                        })
                      }
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </Box>
                ))
              )}
            </Box>
            <Dialog
              open={activityDialogOpen}
              onClose={() => setActivityDialogOpen(false)}
              fullWidth
              maxWidth="sm"
            >
              <DialogTitle>Add high-risk work activities</DialogTitle>
              <DialogContent dividers>
                {HIGH_RISK_ACTIVITIES.filter(
                  (activity) => !form.highRiskActivities.includes(activity)
                ).length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    All high-risk activities are already on this SWMS.
                  </Typography>
                ) : (
                  <OptionChecklist
                    options={HIGH_RISK_ACTIVITIES.filter(
                      (activity) => !form.highRiskActivities.includes(activity)
                    )}
                    selected={activityDraft}
                    onToggle={(value) =>
                      setActivityDraft((current) => toggleInList(current, value))
                    }
                  />
                )}
              </DialogContent>
              <DialogActions>
                <Button type="button" onClick={() => setActivityDialogOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="contained"
                  disabled={activityDraft.length === 0}
                  onClick={() => {
                    update({
                      highRiskActivities: orderedSelection(
                        new Set([...form.highRiskActivities, ...activityDraft]),
                        HIGH_RISK_ACTIVITIES
                      ),
                    });
                    setActivityDialogOpen(false);
                  }}
                  sx={{
                    backgroundColor: "#1976d2",
                    "&:hover": { backgroundColor: "#1565c0" },
                  }}
                >
                  Add
                </Button>
              </DialogActions>
            </Dialog>
          </Section>

          <Section
            title="PPE and equipment"
            description="Task PPE comes from the selected categories. Tick or untick it when the site needs something different."
          >
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" },
                gap: 2,
                mb: 2,
              }}
            >
              <Box
                sx={{
                  border: "1px solid rgba(0,0,0,0.12)",
                  borderRadius: 1,
                  px: 1.5,
                  py: 1,
                }}
              >
                <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>
                  Required PPE
                </Typography>
                <OptionChecklist
                  options={REQUIRED_PPE}
                  selected={form.ppe}
                  onToggle={(value) =>
                    update({
                      ppe: orderedSelection(new Set(toggleInList(form.ppe, value)), PPE_OPTIONS),
                    })
                  }
                />
              </Box>
              <Box
                sx={{
                  border: "1px solid rgba(0,0,0,0.12)",
                  borderRadius: 1,
                  px: 1.5,
                  py: 1,
                }}
              >
                <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>
                  Task specific PPE
                </Typography>
                <OptionChecklist
                  options={TASK_SPECIFIC_PPE}
                  selected={form.ppe}
                  onToggle={(value) =>
                    update({
                      ppe: orderedSelection(new Set(toggleInList(form.ppe, value)), PPE_OPTIONS),
                    })
                  }
                />
              </Box>
            </Box>
            <TextField
              label="Equipment"
              value={form.equipment}
              onChange={(event) => update({ equipment: event.target.value })}
              placeholder="Equipment for this site"
              fullWidth
              multiline
              minRows={2}
            />
          </Section>

          <Section
            title="SWMS items"
            description="Steps brought in from the selected tasks. Edit them for this project, or add another step."
          >
            {form.items.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                Select a task to bring in its steps, or add an item.
              </Typography>
            ) : (
              <SwmsItemTable
                items={form.items}
                taskNames={taskNames}
                onChange={(items) => update({ items })}
              />
            )}
            <Button
              type="button"
              startIcon={<AddIcon />}
              sx={{ mt: 1.5 }}
              onClick={() => update({ items: [...form.items, blankItem()] })}
            >
              Add item
            </Button>
          </Section>

          <Section
            title="Site specific SWMS items"
            description="Steps that apply to this site and are not covered by the selected tasks."
          >
            {form.siteItems.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                No site specific items yet.
              </Typography>
            ) : (
              <SwmsItemTable
                items={form.siteItems}
                taskNames={taskNames}
                onChange={(siteItems) => update({ siteItems })}
              />
            )}
            <Button
              type="button"
              startIcon={<AddIcon />}
              sx={{ mt: 1.5 }}
              onClick={() => update({ siteItems: [...form.siteItems, blankItem()] })}
            >
              Add site specific item
            </Button>
          </Section>
        </Box>
      )}

      <Dialog open={confirmFinalise} onClose={() => !actionBusy && setConfirmFinalise(false)}>
        <DialogTitle>Finalise SWMS</DialogTitle>
        <DialogContent>
          <Typography>
            Set this SWMS to Finalised? Staff can sign it after that. Editing it later clears those signatures.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmFinalise(false)} disabled={actionBusy === "finalise"}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={finaliseSwms}
            disabled={actionBusy === "finalise"}
            sx={{ backgroundColor: GREEN, "&:hover": { backgroundColor: "#176232" } }}
          >
            {actionBusy === "finalise" ? "Finalising..." : "Finalise"}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ProjectSwmsBuilder;
