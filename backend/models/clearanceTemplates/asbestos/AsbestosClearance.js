const mongoose = require("mongoose");
const { stripPdfBuffer } = require("../../../utils/clearanceStoredPdf");

const asbestosClearanceSchema = new mongoose.Schema(
  {
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Project",
      required: true,
    },
    asbestosRemovalJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AsbestosRemovalJob",
      required: false,
    },
    clearanceDate: {
      type: Date,
      required: true,
    },
    inspectionTime: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ["in progress", "complete", "Site Work Complete", "closed"],
      default: "in progress",
    },
    clearanceType: {
      type: String,
      enum: ["Non-friable", "Friable", "Friable (Non-Friable Conditions)", "Vehicle/Equipment"],
      required: true,
    },
    jurisdiction: {
      type: String,
      enum: ["ACT", "NSW"],
      required: true,
    },
    secondaryHeader: {
      type: String,
      required: false,
    },
    LAA: {
      type: String,
      required: true,
    },
    asbestosRemovalist: {
      type: String,
      required: true,
    },
    airMonitoring: {
      type: Boolean,
      default: false,
    },
    airMonitoringReport: {
      type: String, // Legacy: single report base64 (use airMonitoringReports for multiple)
    },
    airMonitoringReports: [
      {
        reportData: { type: String },
        shiftDate: { type: Date },
        shiftId: { type: mongoose.Schema.Types.ObjectId, ref: "Shift" },
      },
    ],
    sitePlan: {
      type: Boolean,
      default: false,
    },
    sitePlanFile: {
      type: String, // Will store the file path or base64 data
    },
    sitePlanSource: {
      type: String,
      enum: ["uploaded", "drawn"],
    },
    sitePlanLegend: [
      {
        color: {
          type: String,
        },
        description: {
          type: String,
        },
      },
    ],
    sitePlanLegendTitle: {
      type: String,
    },
    sitePlanFigureTitle: {
      type: String,
    },
    /** Multiple appendix site plans (array order = PDF order). */
    sitePlanAppendices: [{
      sitePlan: { type: Boolean, default: true },
      sitePlanFile: { type: String },
      sitePlanSource: { type: String, enum: ['uploaded', 'drawn'] },
      sitePlanLegend: [{ color: String, description: String }],
      sitePlanLegendTitle: { type: String },
      sitePlanFigureTitle: { type: String },
    }],
    /** When the friable enclosure inspection was performed (optional; used on enclosure certificate). */
    enclosureInspectionDateTime: {
      type: Date,
      required: false,
    },
    /** Full name of the LAA who performed the enclosure inspection (enclosure certificate). */
    enclosureInspectedBy: {
      type: String,
      required: false,
    },
    /** Narrative for the enclosure inspection certificate (body text under intro). */
    enclosureDescription: {
      type: String,
      required: false,
    },
    /** Appendix photos for the enclosure inspection certificate (data URLs + optional caption). */
    enclosurePhotos: [
      {
        data: { type: String, required: true },
        description: { type: String, required: false },
      },
    ],
    /** True when created from the job Enclosure Inspection tab (not a standard clearance). */
    isEnclosureCertificate: {
      type: Boolean,
      default: false,
    },
    jobSpecificExclusions: {
      type: String, // Job-specific exclusions text
    },
    notes: {
      type: String,
    },
    vehicleEquipmentDescription: {
      type: String,
      required: false,
    },
    // Array of clearance items embedded directly in the clearance job
    items: {
      type: [{
        locationDescription: {
          type: String,
          required: true,
        },
        levelFloor: {
          type: String,
          required: false,
        },
        roomArea: {
          type: String,
          required: true,
        },
        materialDescription: {
          type: String,
          required: true,
        },
        asbestosType: {
          type: String,
          enum: ["non-friable", "friable"],
          required: true,
        },
        photographs: [{
        data: {
          type: String, // Base64 image data
          required: true,
        },
        fullResolutionData: {
          type: String, // Original full-resolution base64 image data (download-only)
          required: false,
        },
        includeInReport: {
          type: Boolean,
          default: true, // By default, include photos in report
        },
        uploadedAt: {
          type: Date,
          default: Date.now,
        },
        photoNumber: {
          type: Number,
          required: false,
        },
        description: {
          type: String,
          required: false,
        },
        arrow: {
          x: { type: Number, required: false },
          y: { type: Number, required: false },
          rotation: { type: Number, default: 0 },
          color: { type: String, required: false },
        },
        arrows: [{
          x: { type: Number, required: true },
          y: { type: Number, required: true },
          // Optional drawn endpoints (tail → tip). Tip mirrors x/y when set.
          x1: { type: Number, required: false },
          y1: { type: Number, required: false },
          x2: { type: Number, required: false },
          y2: { type: Number, required: false },
          rotation: { type: Number, default: -45 },
          color: { type: String, default: "#f44336" },
        }],
      }],
        notes: {
          type: String,
        },
      }],
      default: [],
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    revision: {
      type: Number,
      default: 0,
      min: 0,
    },
    revisionReasons: [{
      revisionNumber: {
        type: Number,
        required: true,
      },
      reason: {
        type: String,
        required: true,
      },
      revisedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
      revisedAt: {
        type: Date,
        default: Date.now,
      },
    }],
    reportApprovedBy: {
      type: String,
      required: false,
    },
    reportIssueDate: {
      type: Date,
      required: false,
    },
    /** Frozen report reference = first-authorisation filename (no .pdf, no revX). */
    reportReference: {
      type: String,
      required: false,
    },
    authorisationRequestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: false,
    },
    authorisationRequestedByEmail: {
      type: String,
      required: false,
    },
    reportViewedAt: {
      type: Date,
      required: false,
    },
    sequenceNumber: {
      type: Number,
      required: false,
      min: 1,
      max: 5,
    },
    // Legislation snapshot at job creation (state-specific, from report template); used for {LEGISLATION} in PDFs
    legislation: [{
      _id: String,
      text: String,
      legislationTitle: String,
      jurisdiction: String,
    }],
    // Persisted clearance report PDF (one generation shared by all users; avoids repeat DocRaptor usage)
    pdfDownloadUrl: { type: String, required: false },
    pdfJobId: { type: String, required: false },
    pdfReadyAt: { type: Date, required: false },
    pdfFilename: { type: String, required: false },
    /** Finished report PDF, kept until clearance content changes. Same role as an assessment pdfBuffer. */
    pdfBuffer: { type: Buffer, required: false },
    /** Path to a merged PDF on disk when the buffer would not fit on the document. */
    mergedPdfPath: { type: String, required: false },
    /** Persisted enclosure inspection certificate PDF (separate from main clearance report). */
    enclosureCertificatePdfReadyAt: { type: Date, required: false },
    enclosureCertificatePdfFilename: { type: String, required: false },
    enclosureCertificateMergedPdfPath: { type: String, required: false },
    enclosureCertificateApprovedBy: { type: String, required: false },
    enclosureCertificateIssueDate: { type: Date, required: false },
    /** Frozen enclosure report reference at first certificate authorisation (no .pdf, no revX). */
    enclosureCertificateReportReference: { type: String, required: false },
    enclosureCertificateAuthorisationRequestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: false,
    },
    enclosureCertificateAuthorisationRequestedByEmail: {
      type: String,
      required: false,
    },
    enclosureCertificateViewedAt: { type: Date, required: false },
    deletedAt: { type: Date, required: false, default: null },
  },
  {
    timestamps: true,
    toJSON: { transform: stripPdfBuffer },
    toObject: { transform: stripPdfBuffer },
  }
);

// Index for better query performance
asbestosClearanceSchema.index({ projectId: 1, status: 1 });
// Covered by the project close check so clearance photos and pdfBuffer stay on disk.
asbestosClearanceSchema.index(
  {
    projectId: 1,
    status: 1,
    deletedAt: 1,
    clearanceType: 1,
    clearanceDate: 1,
    asbestosRemovalist: 1,
  },
  { name: "asbestosClearance_open_check" }
);
asbestosClearanceSchema.index({ clearanceDate: 1 });
asbestosClearanceSchema.index({ asbestosRemovalJobId: 1 });
asbestosClearanceSchema.index({ projectId: 1, clearanceType: 1, clearanceDate: 1 });

// fullResolutionData is not used in PDFs; storing it per photo can push the whole clearance over MongoDB's 16MB cap.
asbestosClearanceSchema.pre("save", function (next) {
  try {
    if (!this.items?.length) return next();
    for (const item of this.items) {
      for (const photo of item.photographs || []) {
        if (photo.fullResolutionData != null && photo.fullResolutionData !== "") {
          if (photo._doc) delete photo._doc.fullResolutionData;
          else delete photo.fullResolutionData;
        }
      }
    }
    this.markModified("items");
  } catch (err) {
    console.warn("AsbestosClearance pre-save strip fullResolutionData:", err.message);
  }
  next();
});

module.exports = mongoose.model("AsbestosClearance", asbestosClearanceSchema); 