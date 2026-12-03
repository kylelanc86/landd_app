import React, { useEffect, useState } from "react";
import {
  Box,
  Breadcrumbs,
  Button,
  Checkbox,
  Chip,
  Collapse,
  FormControlLabel,
  IconButton,
  Link,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
  Autocomplete,
} from "@mui/material";
import {
  Add as AddIcon,
  ArrowBack as ArrowBackIcon,
  Delete as DeleteIcon,
  ExpandLess as ExpandLessIcon,
  ExpandMore as ExpandMoreIcon,
} from "@mui/icons-material";
import { useNavigate, useParams } from "react-router-dom";
import { useSnackbar } from "../../context/SnackbarContext";
import {
  HAZARD_TYPES,
  HIGH_RISK_ACTIVITIES,
  REQUIRED_PPE,
  TASK_SPECIFIC_PPE,
} from "../../data/swmsOptions";
import swmsCategoryService from "../../services/swmsCategoryService";
import {
  PROBABILITY_OPTIONS,
  SEVERITY_OPTIONS,
  RATING_COLOURS,
  getSwmsRiskRating,
} from "../../utils/swmsRiskMatrix";

const newItem = () => ({
  key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  procedure: "",
  hazard: "",
  beforeProbability: "",
  beforeSeverity: "",
  control: "",
  afterProbability: "",
  afterSeverity: "",
  responsibility: "",
});

const itemFromApi = (item) => ({
  key: item._id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  procedure: item.procedure || item.text || "",
  hazard: item.hazard || "",
  beforeProbability: item.riskBefore?.probability
    ? String(item.riskBefore.probability)
    : "",
  beforeSeverity: item.riskBefore?.severity
    ? String(item.riskBefore.severity)
    : "",
  control: item.control || "",
  afterProbability: item.riskAfter?.probability
    ? String(item.riskAfter.probability)
    : "",
  afterSeverity: item.riskAfter?.severity ? String(item.riskAfter.severity) : "",
  responsibility: item.responsibility || "",
});

const itemHasContent = (item) =>
  Boolean(
    item.procedure.trim() ||
      item.hazard.trim() ||
      item.control.trim() ||
      item.responsibility.trim() ||
      item.beforeProbability ||
      item.beforeSeverity ||
      item.afterProbability ||
      item.afterSeverity
  );

const itemTextFieldSx = {
  "& .MuiOutlinedInput-root": {
    padding: "6px 8px",
    fontSize: "0.75rem",
    lineHeight: 1.35,
  },
  "& .MuiInputBase-input": {
    fontSize: "0.75rem",
    lineHeight: 1.35,
    padding: 0,
  },
};

const riskSelectSx = {
  minWidth: 0,
  "& .MuiSelect-select": {
    fontSize: "0.75rem",
    lineHeight: 1.3,
    py: "5px",
    pl: "8px",
    pr: "22px !important",
  },
};

const levelOptions = (options) => [
  <MenuItem key="none" value="" sx={{ fontSize: "0.75rem", minHeight: 32 }}>
    Clear
  </MenuItem>,
  ...options.map((option) => (
    <MenuItem
      key={option.value}
      value={String(option.value)}
      sx={{ fontSize: "0.75rem", minHeight: 32 }}
    >
      {option.value} {option.label}
    </MenuItem>
  )),
];

const toggleValue = (current, value) =>
  current.includes(value)
    ? current.filter((item) => item !== value)
    : [...current, value];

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

const RiskSelect = ({ label, shortLabel, value, options, onChange }) => (
  <TextField
    select
    size="small"
    fullWidth
    value={value}
    onChange={(event) => onChange(event.target.value)}
    aria-label={label}
    sx={riskSelectSx}
    SelectProps={{
      displayEmpty: true,
      renderValue: (selected) => (
        <Box
          component="span"
          sx={{ color: selected ? "text.primary" : "text.secondary", fontSize: "0.75rem" }}
        >
          {selected ? `${shortLabel} ${selected}` : shortLabel}
        </Box>
      ),
    }}
    inputProps={{ "aria-label": label }}
  >
    {levelOptions(options)}
  </TextField>
);

const RiskInputs = ({ probability, severity, onChange }) => {
  const result = getSwmsRiskRating(probability, severity);
  const colours = result ? RATING_COLOURS[result.rating] : null;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5, minWidth: 0 }}>
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0.5 }}>
        <RiskSelect
          label="Probability"
          shortLabel="P"
          value={probability}
          options={PROBABILITY_OPTIONS}
          onChange={(next) => onChange({ probability: next })}
        />
        <RiskSelect
          label="Severity"
          shortLabel="S"
          value={severity}
          options={SEVERITY_OPTIONS}
          onChange={(next) => onChange({ severity: next })}
        />
      </Box>
      {result ? (
        <Box
          sx={{
            textAlign: "center",
            fontSize: "0.7rem",
            fontWeight: 700,
            lineHeight: 1.3,
            py: 0.25,
            borderRadius: "4px",
            backgroundColor: colours.backgroundColor,
            color: colours.color,
          }}
        >
          {result.rating} · {result.score}
        </Box>
      ) : (
        <Typography sx={{ fontSize: "0.65rem", lineHeight: 1.2, color: "text.secondary" }}>
          Set both
        </Typography>
      )}
    </Box>
  );
};

const matrixCellSx = (rating) => {
  const colours = RATING_COLOURS[rating];
  return {
    backgroundColor: `${colours.backgroundColor} !important`,
    color: `${colours.color} !important`,
    textAlign: "center",
    fontWeight: 700,
    fontSize: "0.75rem",
    lineHeight: 1.25,
    border: "3px solid #ffffff !important",
    py: 1,
    px: 0.5,
    "&:hover": {
      backgroundColor: `${colours.backgroundColor} !important`,
    },
  };
};

const SwmsCategoryForm = () => {
  const { categoryId } = useParams();
  const isNew = !categoryId;
  const navigate = useNavigate();
  const { showSnackbar } = useSnackbar();
  const [name, setName] = useState("");
  const [hazardTypes, setHazardTypes] = useState([]);
  const [highRiskActivities, setHighRiskActivities] = useState([]);
  const [ppe, setPpe] = useState([]);
  const [items, setItems] = useState([newItem()]);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [matrixOpen, setMatrixOpen] = useState(false);

  useEffect(() => {
    if (isNew) return undefined;

    let active = true;
    const loadCategory = async () => {
      try {
        setLoading(true);
        const response = await swmsCategoryService.getById(categoryId);
        if (!active) return;
        const category = response.data;
        setName(category.name || "");
        const stored = category.hazardTypes?.length
          ? category.hazardTypes
          : category.workTypes || [];
        setHazardTypes(stored.filter((value) => HAZARD_TYPES.includes(value)));
        setHighRiskActivities(category.highRiskActivities || []);
        setPpe(category.ppe || []);
        setItems(
          category.items?.length ? category.items.map(itemFromApi) : [newItem()]
        );
      } catch (error) {
        console.error("Error loading SWMS category:", error);
        showSnackbar(
          error.response?.data?.message || "Failed to load SWMS category",
          "error"
        );
        navigate("/admin/swms");
      } finally {
        if (active) setLoading(false);
      }
    };

    loadCategory();
    return () => {
      active = false;
    };
    // showSnackbar is recreated when the snackbar opens, so it stays out of the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryId, isNew, navigate]);

  const updateItem = (key, changes) => {
    setItems((current) =>
      current.map((item) => (item.key === key ? { ...item, ...changes } : item))
    );
  };

  const handleSave = async (event) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      showSnackbar("Category name is required", "warning");
      return;
    }
    if (hazardTypes.length === 0) {
      showSnackbar("Select at least one hazard type", "warning");
      return;
    }

    const payload = {
      name: trimmedName,
      hazardTypes,
      highRiskActivities,
      ppe,
      items: items.filter(itemHasContent).map((item) => ({
        procedure: item.procedure.trim(),
        hazard: item.hazard.trim(),
        riskBefore: {
          probability: item.beforeProbability,
          severity: item.beforeSeverity,
        },
        control: item.control.trim(),
        riskAfter: {
          probability: item.afterProbability,
          severity: item.afterSeverity,
        },
        responsibility: item.responsibility.trim(),
      })),
    };

    try {
      setSaving(true);
      if (isNew) {
        await swmsCategoryService.create(payload);
        showSnackbar("SWMS category created", "success");
      } else {
        await swmsCategoryService.update(categoryId, payload);
        showSnackbar("SWMS category updated", "success");
      }
      navigate("/admin/swms");
    } catch (error) {
      showSnackbar(
        error.response?.data?.message || "Failed to save SWMS category",
        "error"
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Box m="20px">
        <Typography>Loading SWMS category...</Typography>
      </Box>
    );
  }

  return (
    <Box m="20px" component="form" onSubmit={handleSave}>
      <Typography variant="h3" component="h1" marginTop="20px" gutterBottom>
        {isNew ? "Add SWMS Category" : "Edit SWMS Category"}
      </Typography>

      <Box sx={{ mt: 4, mb: 3 }}>
        <Breadcrumbs>
          <Link
            component="button"
            type="button"
            variant="body1"
            onClick={() => navigate("/admin")}
            sx={{ display: "flex", alignItems: "center", cursor: "pointer" }}
          >
            <ArrowBackIcon sx={{ mr: 1 }} />
            Admin Home
          </Link>
          <Link
            component="button"
            type="button"
            variant="body1"
            onClick={() => navigate("/admin/swms")}
            sx={{ cursor: "pointer" }}
          >
            SWMS
          </Link>
          <Typography color="text.primary">
            {isNew ? "Add Category" : name || "Edit Category"}
          </Typography>
        </Breadcrumbs>
      </Box>

      <Paper sx={{ p: 3, mb: 3 }}>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" },
            gap: 2,
          }}
        >
          <TextField
            label="Category name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            fullWidth
            autoFocus
          />
          <Autocomplete
            multiple
            options={HAZARD_TYPES}
            value={hazardTypes}
            onChange={(event, newValue) => setHazardTypes(newValue)}
            renderInput={(params) => (
              <TextField
                {...params}
                label="Hazard type"
                placeholder={hazardTypes.length ? "" : "Select hazard types"}
              />
            )}
            renderTags={(value, getTagProps) =>
              value.map((option, index) => {
                const { key, ...tagProps } = getTagProps({ index });
                return <Chip key={key} label={option} {...tagProps} />;
              })
            }
          />
        </Box>
      </Paper>

      <Paper sx={{ p: 3, mb: 3 }}>
        <Typography variant="h5">High-risk construction work and PPE</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
          Tick the high-risk construction activities this task includes, and the
          PPE required to do it. Both are added to a project SWMS when this
          category is selected.
        </Typography>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: { xs: "1fr", md: "1.4fr 0.8fr" },
            gap: 3,
          }}
        >
          <Box>
            <Typography sx={{ fontWeight: 700, mb: 1 }}>
              High-risk activities ({highRiskActivities.length})
            </Typography>
            <Box
              sx={{
                maxHeight: 420,
                overflowY: "auto",
                border: "1px solid rgba(0,0,0,0.12)",
                borderRadius: 1,
                px: 1.5,
                py: 1,
              }}
            >
              <OptionChecklist
                options={HIGH_RISK_ACTIVITIES}
                selected={highRiskActivities}
                onToggle={(value) =>
                  setHighRiskActivities((current) => toggleValue(current, value))
                }
              />
            </Box>
          </Box>
          <Box>
            <Typography sx={{ fontWeight: 700, mb: 1 }}>
              PPE ({ppe.length})
            </Typography>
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
                selected={ppe}
                onToggle={(value) => setPpe((current) => toggleValue(current, value))}
              />
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontWeight: 700, display: "block", mt: 1 }}
              >
                Task specific PPE
              </Typography>
              <OptionChecklist
                options={TASK_SPECIFIC_PPE}
                selected={ppe}
                onToggle={(value) => setPpe((current) => toggleValue(current, value))}
              />
            </Box>
          </Box>
        </Box>
      </Paper>

      <Paper sx={{ p: 3 }}>
        <Box
          display="flex"
          justifyContent="space-between"
          alignItems="center"
          gap={2}
          mb={2}
          flexWrap="wrap"
        >
          <Box>
            <Typography variant="h5">SWMS items</Typography>
          </Box>
          <Button
            type="button"
            onClick={() => setMatrixOpen((open) => !open)}
            endIcon={matrixOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
          >
            Risk matrix
          </Button>
        </Box>

        <Collapse in={matrixOpen}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            Risk rating uses the 5×5 matrix. A lower score is a higher risk.
            High is 1–6, medium is 7–15, and low is 16–25.
          </Typography>
          <TableContainer sx={{ mb: 2, maxWidth: 760 }}>
            <Table size="small" sx={{ tableLayout: "fixed" }}>
              <TableHead>
                <TableRow sx={{ "&:hover": { backgroundColor: "transparent" } }}>
                  <TableCell sx={{ width: "22%", fontSize: "0.72rem", lineHeight: 1.2, whiteSpace: "normal" }}>
                    Severity
                  </TableCell>
                  {PROBABILITY_OPTIONS.map((probability) => (
                    <TableCell
                      key={probability.value}
                      align="center"
                      sx={{ fontSize: "0.72rem", lineHeight: 1.2, whiteSpace: "normal", px: 0.5 }}
                    >
                      <Box sx={{ fontWeight: 700 }}>{probability.value}</Box>
                      {probability.label}
                    </TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {SEVERITY_OPTIONS.map((severity) => (
                  <TableRow
                    key={severity.value}
                    sx={{ "&:hover": { backgroundColor: "transparent" } }}
                  >
                    <TableCell sx={{ fontWeight: 700, fontSize: "0.75rem", lineHeight: 1.25, whiteSpace: "normal" }}>
                      {severity.value} {severity.label}
                    </TableCell>
                    {PROBABILITY_OPTIONS.map((probability) => {
                      const result = getSwmsRiskRating(
                        probability.value,
                        severity.value
                      );
                      return (
                        <TableCell key={probability.value} sx={matrixCellSx(result.rating)}>
                          {result.score}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </Collapse>

        <TableContainer>
          <Table
            size="small"
            sx={{
              width: "100%",
              tableLayout: "fixed",
              "& .MuiTableCell-root": {
                px: 0.75,
                py: 0.75,
                verticalAlign: "top",
              },
              "& .MuiTableCell-head": {
                fontSize: "0.72rem",
                lineHeight: 1.25,
                whiteSpace: "normal",
                verticalAlign: "bottom",
              },
            }}
          >
            <TableHead>
              <TableRow sx={{ "&:hover": { backgroundColor: "transparent" } }}>
                <TableCell sx={{ width: "5%" }}>#</TableCell>
                <TableCell sx={{ width: "16%" }}>Specific work procedures</TableCell>
                <TableCell sx={{ width: "13%" }}>Hazard</TableCell>
                <TableCell sx={{ width: "16%" }}>Risk before controls</TableCell>
                <TableCell sx={{ width: "15%" }}>Control</TableCell>
                <TableCell sx={{ width: "16%" }}>Risk after controls</TableCell>
                <TableCell sx={{ width: "13%" }}>Responsibility</TableCell>
                <TableCell sx={{ width: "6%" }} />
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((item, index) => (
                <TableRow key={item.key} sx={{ verticalAlign: "top" }}>
                  <TableCell sx={{ fontWeight: 700, verticalAlign: "top" }}>
                    {index + 1}
                  </TableCell>
                  <TableCell sx={{ verticalAlign: "top" }}>
                    <TextField
                      value={item.procedure}
                      onChange={(event) =>
                        updateItem(item.key, { procedure: event.target.value })
                      }
                      placeholder="Specific work procedures"
                      fullWidth
                      multiline
                      minRows={2}
                      size="small"
                      sx={itemTextFieldSx}
                    />
                  </TableCell>
                  <TableCell sx={{ verticalAlign: "top" }}>
                    <TextField
                      value={item.hazard}
                      onChange={(event) =>
                        updateItem(item.key, { hazard: event.target.value })
                      }
                      placeholder="Hazard"
                      fullWidth
                      multiline
                      minRows={2}
                      size="small"
                      sx={itemTextFieldSx}
                    />
                  </TableCell>
                  <TableCell sx={{ verticalAlign: "top" }}>
                    <RiskInputs
                      probability={item.beforeProbability}
                      severity={item.beforeSeverity}
                      onChange={(changes) =>
                        updateItem(item.key, {
                          beforeProbability:
                            changes.probability ?? item.beforeProbability,
                          beforeSeverity: changes.severity ?? item.beforeSeverity,
                        })
                      }
                    />
                  </TableCell>
                  <TableCell sx={{ verticalAlign: "top" }}>
                    <TextField
                      value={item.control}
                      onChange={(event) =>
                        updateItem(item.key, { control: event.target.value })
                      }
                      placeholder="Control"
                      fullWidth
                      multiline
                      minRows={2}
                      size="small"
                      sx={itemTextFieldSx}
                    />
                  </TableCell>
                  <TableCell sx={{ verticalAlign: "top" }}>
                    <RiskInputs
                      probability={item.afterProbability}
                      severity={item.afterSeverity}
                      onChange={(changes) =>
                        updateItem(item.key, {
                          afterProbability:
                            changes.probability ?? item.afterProbability,
                          afterSeverity: changes.severity ?? item.afterSeverity,
                        })
                      }
                    />
                  </TableCell>
                  <TableCell sx={{ verticalAlign: "top" }}>
                    <TextField
                      value={item.responsibility}
                      onChange={(event) =>
                        updateItem(item.key, {
                          responsibility: event.target.value,
                        })
                      }
                      placeholder="Responsibility"
                      fullWidth
                      multiline
                      minRows={2}
                      size="small"
                      sx={itemTextFieldSx}
                    />
                  </TableCell>
                  <TableCell sx={{ verticalAlign: "top" }}>
                    <IconButton
                      type="button"
                      size="small"
                      color="error"
                      aria-label={`Remove item ${index + 1}`}
                      sx={{ p: 0.5 }}
                      onClick={() =>
                        setItems((current) =>
                          current.filter((row) => row.key !== item.key)
                        )
                      }
                    >
                      <DeleteIcon />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>

        <Box display="flex" justifyContent="space-between" gap={2} mt={2} flexWrap="wrap">
          <Button
            type="button"
            startIcon={<AddIcon />}
            onClick={() => setItems((current) => [...current, newItem()])}
          >
            Add item
          </Button>
          <Box display="flex" gap={1}>
            <Button type="button" onClick={() => navigate("/admin/swms")} disabled={saving}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="contained"
              disabled={saving}
              sx={{
                backgroundColor: "#1976d2",
                "&:hover": { backgroundColor: "#1565c0" },
              }}
            >
              {saving ? "Saving..." : "Save Category"}
            </Button>
          </Box>
        </Box>
      </Paper>
    </Box>
  );
};

export default SwmsCategoryForm;
