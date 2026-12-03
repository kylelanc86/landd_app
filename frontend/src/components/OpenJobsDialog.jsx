import React from "react";
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";

export function isClosingProjectStatus(status) {
  const value = String(status || "").trim().toLowerCase();
  return value === "job complete" || value === "cancelled";
}

export function ReviewingJobsDialog({ open }) {
  return (
    <Dialog
      open={open}
      maxWidth="xs"
      fullWidth
      disableEscapeKeyDown
      PaperProps={{
        sx: {
          borderRadius: 3,
          boxShadow: "0 20px 60px rgba(0, 0, 0, 0.15)",
        },
      }}
    >
      <DialogContent sx={{ px: 3, py: 3, border: "none" }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
          <CircularProgress size={32} />
          <Box>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>
              Checking open jobs
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Reviewing jobs on this project before the status can change.
            </Typography>
          </Box>
        </Box>
      </DialogContent>
    </Dialog>
  );
}

export function getOpenJobsError(error) {
  const data = error?.response?.data;
  if (data?.code === "OPEN_JOBS" && Array.isArray(data.openJobs)) {
    return data;
  }
  return null;
}

function groupJobs(openJobs) {
  const groups = [];
  const indexByCategory = new Map();

  (openJobs || []).forEach((job) => {
    const category = job.category || "Open jobs";
    if (!indexByCategory.has(category)) {
      indexByCategory.set(category, groups.length);
      groups.push({ category, jobs: [] });
    }
    groups[indexByCategory.get(category)].jobs.push(job);
  });

  return groups;
}

const OpenJobsDialog = ({ open, onClose, targetStatus, openJobs = [] }) => {
  const statusLabel = targetStatus || "Job complete";
  const groups = groupJobs(openJobs);
  const count = openJobs.length;
  const jobWord = count === 1 ? "job" : "jobs";
  const pronoun = count === 1 ? "It needs" : "They need";

  return (
    <Dialog
      open={open}
      onClose={onClose}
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
            bgcolor: "warning.main",
            color: "white",
            flexShrink: 0,
          }}
        >
          <WarningAmberIcon sx={{ fontSize: 22 }} />
        </Box>
        <Typography variant="h5" component="div" sx={{ fontWeight: 600 }}>
          Open jobs must be closed
        </Typography>
      </DialogTitle>

      <DialogContent sx={{ px: 3, pt: 1, pb: 1, border: "none" }}>
        <Typography variant="body1" sx={{ color: "text.primary", mb: 2 }}>
          This project still has the following open {jobWord}. {pronoun} to be
          closed before the project status can be set to {statusLabel}.
        </Typography>

        <Box
          sx={{
            maxHeight: 360,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {groups.map((group) => (
            <Box key={group.category}>
              <Typography
                variant="subtitle2"
                sx={{ fontWeight: 600, mb: 0.5, color: "text.secondary" }}
              >
                {group.category}
              </Typography>
              {group.jobs.map((job) => (
                <Box
                  key={job.id}
                  sx={{
                    py: 0.75,
                    borderTop: "1px solid",
                    borderColor: "divider",
                  }}
                >
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {job.label}
                  </Typography>
                  {job.detail ? (
                    <Typography variant="body2" color="text.secondary">
                      {job.detail}
                    </Typography>
                  ) : null}
                </Box>
              ))}
            </Box>
          ))}
        </Box>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 3, pt: 2, border: "none" }}>
        <Button
          onClick={onClose}
          variant="contained"
          sx={{
            minWidth: 100,
            borderRadius: 2,
            textTransform: "none",
            fontWeight: 500,
          }}
        >
          OK
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default OpenJobsDialog;
