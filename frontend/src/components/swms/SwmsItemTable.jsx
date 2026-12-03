import React from "react";
import {
  Box,
  IconButton,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@mui/material";
import { Delete as DeleteIcon } from "@mui/icons-material";
import {
  PROBABILITY_OPTIONS,
  SEVERITY_OPTIONS,
  RATING_COLOURS,
  getSwmsRiskRating,
} from "../../utils/swmsRiskMatrix";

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

const RiskSelect = ({ label, shortLabel, value, options, onChange }) => (
  <TextField
    select
    size="small"
    fullWidth
    value={value}
    onChange={(event) => onChange(event.target.value)}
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

const TextCell = ({ value, placeholder, onChange }) => (
  <TextField
    value={value}
    onChange={(event) => onChange(event.target.value)}
    placeholder={placeholder}
    fullWidth
    multiline
    minRows={2}
    size="small"
    sx={itemTextFieldSx}
  />
);

const SwmsItemTable = ({ items, taskNames, onChange }) => {
  const updateItem = (key, changes) => {
    onChange(items.map((item) => (item.key === key ? { ...item, ...changes } : item)));
  };

  return (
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
            <TableCell sx={{ width: "4%" }}>#</TableCell>
            <TableCell sx={{ width: "18%" }}>Specific work procedures</TableCell>
            <TableCell sx={{ width: "14%" }}>Hazard</TableCell>
            <TableCell sx={{ width: "15%" }}>Risk before controls</TableCell>
            <TableCell sx={{ width: "16%" }}>Control</TableCell>
            <TableCell sx={{ width: "15%" }}>Risk after controls</TableCell>
            <TableCell sx={{ width: "12%" }}>Responsibility</TableCell>
            <TableCell sx={{ width: "6%" }} />
          </TableRow>
        </TableHead>
        <TableBody>
          {items.map((item, index) => {
            const taskName = item.categoryId ? taskNames?.get(item.categoryId) : "";
            return (
              <TableRow key={item.key}>
                <TableCell sx={{ fontWeight: 700 }}>{index + 1}</TableCell>
                <TableCell>
                  {taskName ? (
                    <Typography
                      sx={{
                        fontSize: "0.65rem",
                        fontWeight: 700,
                        letterSpacing: "0.03em",
                        textTransform: "uppercase",
                        color: "#1f7a3a",
                        mb: 0.5,
                        lineHeight: 1.2,
                      }}
                    >
                      {taskName}
                    </Typography>
                  ) : null}
                  <TextCell
                    value={item.procedure}
                    placeholder="Specific work procedures"
                    onChange={(procedure) => updateItem(item.key, { procedure })}
                  />
                </TableCell>
                <TableCell>
                  <TextCell
                    value={item.hazard}
                    placeholder="Hazard"
                    onChange={(hazard) => updateItem(item.key, { hazard })}
                  />
                </TableCell>
                <TableCell>
                  <RiskInputs
                    probability={item.beforeProbability}
                    severity={item.beforeSeverity}
                    onChange={(changes) =>
                      updateItem(item.key, {
                        beforeProbability: changes.probability ?? item.beforeProbability,
                        beforeSeverity: changes.severity ?? item.beforeSeverity,
                      })
                    }
                  />
                </TableCell>
                <TableCell>
                  <TextCell
                    value={item.control}
                    placeholder="Control"
                    onChange={(control) => updateItem(item.key, { control })}
                  />
                </TableCell>
                <TableCell>
                  <RiskInputs
                    probability={item.afterProbability}
                    severity={item.afterSeverity}
                    onChange={(changes) =>
                      updateItem(item.key, {
                        afterProbability: changes.probability ?? item.afterProbability,
                        afterSeverity: changes.severity ?? item.afterSeverity,
                      })
                    }
                  />
                </TableCell>
                <TableCell>
                  <TextCell
                    value={item.responsibility}
                    placeholder="Responsibility"
                    onChange={(responsibility) => updateItem(item.key, { responsibility })}
                  />
                </TableCell>
                <TableCell>
                  <IconButton
                    type="button"
                    size="small"
                    color="error"
                    aria-label={`Remove item ${index + 1}`}
                    sx={{ p: 0.5 }}
                    onClick={() => onChange(items.filter((row) => row.key !== item.key))}
                  >
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
};

export default SwmsItemTable;
