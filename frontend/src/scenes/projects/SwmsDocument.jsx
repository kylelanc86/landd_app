import React, { useMemo } from "react";
import { Box, Chip, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import CheckIcon from "@mui/icons-material/Check";
import {
  HIGH_RISK_ACTIVITIES,
  MANDATORY_QUALIFICATIONS,
  REQUIRED_PPE,
  ROLE_QUALIFICATIONS,
  TASK_SPECIFIC_PPE,
} from "../../data/swmsOptions";
import { RATING_COLOURS } from "../../utils/swmsRiskMatrix";

const GREEN = "#1f7a3a";
const BLACK = "#1c1c1c";
const GREY = "#5c6166";
const LINE = "#e2e2e2";

const PCBU = {
  businessName: "Lancaster & Dickenson Consulting Pty Ltd",
  address: "Unit 4, 6 Dacre Street, Mitchell ACT 2911",
  abn: "74 169 785 915",
  phone: "(02) 6241 2779",
  email: "enquiries@landd.com.au",
};

const SectionTitle = ({ children }) => (
  <Typography
    sx={{
      color: GREEN,
      fontWeight: 800,
      fontSize: "0.72rem",
      letterSpacing: "0.08em",
      textTransform: "uppercase",
      mb: 1.25,
    }}
  >
    {children}
  </Typography>
);

const Field = ({ label, value }) => (
  <Box sx={{ mb: 1.25 }}>
    <Typography sx={{ color: GREY, fontSize: "0.7rem", fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase" }}>
      {label}
    </Typography>
    <Typography sx={{ color: BLACK, fontSize: "0.92rem", whiteSpace: "pre-wrap" }}>
      {value || "Not recorded"}
    </Typography>
  </Box>
);

const Mark = ({ on }) => (
  <Box
    sx={{
      width: 16,
      height: 16,
      mt: "2px",
      borderRadius: "3px",
      border: "1.5px solid",
      borderColor: on ? GREEN : "#c8c8c8",
      backgroundColor: on ? GREEN : "#fff",
      color: "#fff",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    }}
  >
    {on ? <CheckIcon sx={{ fontSize: 13 }} /> : null}
  </Box>
);

const CheckLine = ({ label, on }) => (
  <Box sx={{ display: "flex", gap: 1.25, py: 0.7, borderBottom: `1px solid ${LINE}` }}>
    <Mark on={on} />
    <Typography
      sx={{
        color: on ? BLACK : "#9aa0a6",
        fontSize: "0.88rem",
        fontWeight: on ? 700 : 400,
        lineHeight: 1.4,
      }}
    >
      {label}
    </Typography>
  </Box>
);

const RiskMark = ({ risk }) => {
  if (!risk?.rating) {
    return (
      <Typography sx={{ color: GREY, fontSize: "0.8rem" }}>
        —
      </Typography>
    );
  }
  const label = risk.score ? `${risk.rating} [${risk.score}]` : risk.rating;
  return (
    <Chip
      size="small"
      label={label}
      sx={{
        ...(RATING_COLOURS[risk.rating] || {}),
        fontWeight: 700,
      }}
    />
  );
};

const headerCellSx = {
  color: "#fff",
  fontWeight: 700,
  fontSize: "0.72rem",
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  borderBottom: "none",
  verticalAlign: "bottom",
};

const bodyCellSx = {
  verticalAlign: "top",
  borderColor: LINE,
  fontSize: "0.84rem",
  color: BLACK,
};

// Layout for the generated SWMS PDF. The project SWMS page is the editable form.
const SwmsDocument = ({ project, categories }) => {
  const includedActivities = useMemo(() => {
    const selected = new Set();
    categories.forEach((category) => {
      (category.highRiskActivities || []).forEach((activity) => selected.add(activity));
    });
    return selected;
  }, [categories]);

  const includedPpe = useMemo(() => {
    const selected = new Set();
    categories.forEach((category) => {
      (category.ppe || []).forEach((item) => selected.add(item));
    });
    return selected;
  }, [categories]);

  const roleQualifications = ROLE_QUALIFICATIONS.filter((item) =>
    includedActivities.has(item.activity)
  );

  const taskRows = useMemo(() => {
    const rows = [];
    categories.forEach((category) => {
      const items = category.items?.length ? category.items : [null];
      items.forEach((item) => rows.push({ category, item }));
    });
    return rows;
  }, [categories]);

  const clientName = project?.client?.name || "";
  const contact = project?.projectContact || {};
  const taskNames = categories.map((category) => category.name);

  return (
    <Box sx={{ backgroundColor: "#eceeec", p: { xs: 1, md: 2 }, borderRadius: 2 }}>
      <Box sx={{ backgroundColor: "#fff", boxShadow: "0 10px 28px rgba(0,0,0,0.08)" }}>
        <Box sx={{ backgroundColor: BLACK, color: "#fff", px: { xs: 2, md: 3 }, py: 2.5 }}>
          <Box display="flex" justifyContent="space-between" gap={2} flexWrap="wrap">
            <Box>
              <Typography sx={{ color: "#3dce67", fontWeight: 800, letterSpacing: "0.12em", fontSize: "0.75rem" }}>
                L&D CONSULTING
              </Typography>
              <Typography sx={{ color: "#d0d0d0", fontSize: "0.85rem", mt: 0.5 }}>
                {PCBU.phone} · {PCBU.email}
              </Typography>
            </Box>
            <Box sx={{ textAlign: { xs: "left", sm: "right" } }}>
              <Typography sx={{ fontWeight: 800, letterSpacing: "0.06em", fontSize: "1.05rem" }}>
                SAFE WORK METHOD STATEMENT
              </Typography>
              <Typography sx={{ color: "#d0d0d0", fontSize: "0.85rem", mt: 0.5 }}>
                {project?.projectID || "Project SWMS"}
              </Typography>
            </Box>
          </Box>
        </Box>
        <Box sx={{ height: 6, backgroundColor: GREEN }} />

        <Box sx={{ px: { xs: 2, md: 3 }, py: 3 }}>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", md: "1.1fr 0.9fr" },
              gap: 3,
              mb: 3,
            }}
          >
            <Box>
              <SectionTitle>Work details</SectionTitle>
              <Field label="Work activity" value={project?.name} />
              <Field label="Workplace location" value={project?.address} />
              <Field
                label="High-risk tasks included"
                value={taskNames.length ? taskNames.join("\n") : "No tasks selected yet"}
              />
            </Box>
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr", md: "1fr" },
                gap: 2,
              }}
            >
              <Box sx={{ backgroundColor: "#f6f6f6", p: 2 }}>
                <SectionTitle>PCBU</SectionTitle>
                <Field label="Business name" value={PCBU.businessName} />
                <Field label="Address" value={PCBU.address} />
                <Field label="ABN" value={PCBU.abn} />
                <Field label="Phone" value={PCBU.phone} />
              </Box>
              <Box sx={{ backgroundColor: "#f6f6f6", p: 2 }}>
                <SectionTitle>Principal contractor</SectionTitle>
                <Field label="Name" value={clientName} />
                <Field label="Contact" value={contact.name} />
                <Field label="Phone" value={contact.number} />
                <Field label="Email" value={contact.email} />
              </Box>
            </Box>
          </Box>

          <Box sx={{ mb: 3 }}>
            <SectionTitle>Qualifications, competencies and licences</SectionTitle>
            <Typography sx={{ fontWeight: 700, fontSize: "0.85rem", mb: 0.5 }}>Mandatory</Typography>
            {MANDATORY_QUALIFICATIONS.map((item) => (
              <Typography key={item} sx={{ fontSize: "0.88rem", color: BLACK, mb: 0.35 }}>
                • {item}
              </Typography>
            ))}
            {roleQualifications.length ? (
              <Box sx={{ mt: 1.5 }}>
                <Typography sx={{ fontWeight: 700, fontSize: "0.85rem", mb: 0.5 }}>
                  Role specific
                </Typography>
                {roleQualifications.map((item) => (
                  <Typography key={item.activity} sx={{ fontSize: "0.88rem", color: BLACK, mb: 0.35 }}>
                    • {item.text}
                  </Typography>
                ))}
              </Box>
            ) : null}
          </Box>

          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" },
              gap: 3,
              mb: 3,
            }}
          >
            <Box>
              <SectionTitle>Required PPE</SectionTitle>
              {REQUIRED_PPE.map((item) => (
                <CheckLine key={item} label={item} on={includedPpe.has(item)} />
              ))}
            </Box>
            <Box>
              <SectionTitle>Task specific PPE</SectionTitle>
              {TASK_SPECIFIC_PPE.map((item) => (
                <CheckLine key={item} label={item} on={includedPpe.has(item)} />
              ))}
            </Box>
          </Box>

          <Box sx={{ mb: 3 }}>
            <SectionTitle>High risk construction work that —</SectionTitle>
            {HIGH_RISK_ACTIVITIES.map((activity) => (
              <CheckLine
                key={activity}
                label={activity}
                on={includedActivities.has(activity)}
              />
            ))}
          </Box>

          <Box sx={{ mb: 3 }}>
            <SectionTitle>Hazards, risks and controls</SectionTitle>
            {taskRows.length === 0 ? (
              <Typography sx={{ color: GREY, fontSize: "0.9rem" }}>
                Select high-risk tasks to add their steps, hazards, and controls.
              </Typography>
            ) : (
              <Box sx={{ overflowX: "auto", border: `1px solid ${LINE}` }}>
                <Table size="small" sx={{ minWidth: 860 }}>
                  <TableHead>
                    <TableRow
                      sx={{
                        backgroundColor: BLACK,
                        "&:hover": { backgroundColor: "transparent" },
                      }}
                    >
                      <TableCell sx={{ ...headerCellSx, minWidth: 200 }}>Tasks and steps</TableCell>
                      <TableCell sx={{ ...headerCellSx, minWidth: 180 }}>Hazards and risks</TableCell>
                      <TableCell sx={{ ...headerCellSx, minWidth: 120 }}>Initial risk</TableCell>
                      <TableCell sx={{ ...headerCellSx, minWidth: 220 }}>Risk control measures</TableCell>
                      <TableCell sx={{ ...headerCellSx, minWidth: 120 }}>Residual risk</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {taskRows.map(({ category, item }, index) => {
                      const rowColor = index % 2 === 0 ? "#fff" : "#f7f7f7";
                      return (
                      <TableRow
                        key={`${category._id}-${item?._id || index}`}
                        sx={{
                          backgroundColor: rowColor,
                          "&:hover": { backgroundColor: rowColor },
                        }}
                      >
                        <TableCell sx={bodyCellSx}>
                          <Typography sx={{ color: GREEN, fontWeight: 800, fontSize: "0.72rem", letterSpacing: "0.04em", textTransform: "uppercase" }}>
                            {category.name}
                          </Typography>
                          <Typography sx={{ whiteSpace: "pre-wrap", mt: 0.5, fontSize: "0.84rem" }}>
                            {item?.procedure || "No steps recorded for this task."}
                          </Typography>
                        </TableCell>
                        <TableCell sx={{ ...bodyCellSx, whiteSpace: "pre-wrap" }}>
                          {item?.hazard || "—"}
                        </TableCell>
                        <TableCell sx={bodyCellSx}>
                          <RiskMark risk={item?.riskBefore} />
                        </TableCell>
                        <TableCell sx={bodyCellSx}>
                          <Typography sx={{ whiteSpace: "pre-wrap", fontSize: "0.84rem" }}>
                            {item?.control || "—"}
                          </Typography>
                          {item?.responsibility ? (
                            <Typography sx={{ color: GREY, fontSize: "0.75rem", mt: 0.75 }}>
                              Responsibility: {item.responsibility}
                            </Typography>
                          ) : null}
                        </TableCell>
                        <TableCell sx={bodyCellSx}>
                          <RiskMark risk={item?.riskAfter} />
                        </TableCell>
                      </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Box>
            )}
          </Box>

          <Box sx={{ mb: 3 }}>
            <SectionTitle>Implementation, monitoring and review</SectionTitle>
            <Typography sx={{ fontSize: "0.88rem", color: BLACK, maxWidth: 760 }}>
              The site supervisor checks the work against this SWMS. Stop the job
              and review the SWMS if the task, location, or hazards change, if a
              control is not working, or if the SWMS is not being followed.
            </Typography>
          </Box>

          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" },
              gap: 3,
            }}
          >
            <Box>
              <SectionTitle>Workers involved in preparing this SWMS</SectionTitle>
              <SignoffTable columns={["Name", "Signature", "Date"]} />
            </Box>
            <Box>
              <SectionTitle>SWMS approver</SectionTitle>
              <SignoffTable columns={["Name", "Signature", "Date"]} />
            </Box>
          </Box>

          <Box sx={{ mt: 3 }}>
            <SectionTitle>Worker confirmation</SectionTitle>
            <Typography sx={{ fontSize: "0.84rem", color: GREY, mb: 1 }}>
              Signing confirms the worker has been consulted, understands the
              hazards and controls, and will follow this SWMS.
            </Typography>
            <SignoffTable columns={["Date received", "Name", "Employer", "Signature"]} />
          </Box>
        </Box>

        <Box sx={{ backgroundColor: "#f3f3f3", px: { xs: 2, md: 3 }, py: 1.25 }}>
          <Typography sx={{ color: GREY, fontSize: "0.75rem" }}>
            L&D Consulting · Safe Work Method Statement · {project?.projectID || ""}
          </Typography>
        </Box>
      </Box>
    </Box>
  );
};

const SignoffTable = ({ columns }) => (
  <Box sx={{ overflowX: "auto", border: `1px solid ${LINE}` }}>
    <Table size="small">
      <TableHead>
        <TableRow sx={{ backgroundColor: "#f3f3f3", "&:hover": { backgroundColor: "transparent" } }}>
          {columns.map((column) => (
            <TableCell
              key={column}
              sx={{ fontSize: "0.72rem", fontWeight: 700, color: GREY, borderColor: LINE }}
            >
              {column}
            </TableCell>
          ))}
        </TableRow>
      </TableHead>
      <TableBody>
        <TableRow>
          {columns.map((column) => (
            <TableCell key={column} sx={{ height: 42, borderColor: LINE }} />
          ))}
        </TableRow>
      </TableBody>
    </Table>
  </Box>
);

export default SwmsDocument;
