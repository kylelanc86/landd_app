const mongoose = require('mongoose');

const AssessmentItemSchema = new mongoose.Schema({
  // itemNumber is optional initially - it will be added later in the process
  // for items that are confirmed to contain asbestos
  itemNumber: { type: Number, required: false },
  sampleReference: { type: String, required: false },
  /** True when this item was created/edited as a "Referred" sample (shares another item's sample reference). */
  isReferred: { type: Boolean, required: false },
  locationDescription: { type: String, required: true },
  levelFloor: { type: String, required: false },
  roomArea: { type: String, required: false },
  materialType: { type: String, required: true },
  asbestosContent: { type: String, required: false },
  asbestosType: { type: String, required: false },
  condition: { type: String, required: false },
  risk: { type: String, required: false },
  photograph: { type: String },
  photographs: [{
    data: {
      type: String, // Base64 image data
      // Not required: a list load excludes this field, and a later save must
      // still succeed if the payload was never stored or was previously dropped.
      required: false,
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
    // Arrow overlays: multiple arrows per photo (legacy single arrow migrated on first use)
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
      color: { type: String, default: '#f44336' },
    }],
  }],
  recommendationActions: { type: String },
  readyForAnalysis: { type: Boolean, default: false },
  /** When this sample was included in a lab submission. Additional samples are stamped when they are sent. */
  submittedToLabAt: { type: Date },

  // Lead assessment item fields
  paintColour: { type: String },
  /** Dust samples: small | medium | large (area in m²) */
  leadSampleArea: { type: String },
  leadContent: { type: String },
  leadConcentration: { type: String },
  status: { type: String },
  // Risk rating (1–3 or 1–4); product used for VERY LOW / LOW / MEDIUM / HIGH RISK
  occupantRating: { type: Number },
  locationRating: { type: Number },
  roomUseRating: { type: Number },
  conditionRating: { type: Number },
  referredLocations: [{
    levelFloor: { type: String },
    roomArea: { type: String },
    surfaceDescription: { type: String },
    recommendationActions: { type: String },
    condition: { type: String },
    occupantRating: { type: Number },
    locationRating: { type: Number },
    roomUseRating: { type: Number },
    conditionRating: { type: Number },
    photographs: [{
      data: { type: String, required: false },
      includeInReport: { type: Boolean, default: true },
      uploadedAt: { type: Date, default: Date.now },
      description: { type: String, required: false },
    }],
  }],

  // Embedded Analysis Data for Fibre ID Analysis
  analysisData: {
    microscope: { type: String, default: "LD-PLM-1" },
    sampleDescription: { type: String },
    sampleType: { type: String, enum: ["mass", "dimensions"], default: "mass" },
    sampleMass: { type: String },
    sampleDimensions: {
      x: { type: String },
      y: { type: String },
      z: { type: String }
    },
    ashing: { type: String, enum: ["yes", "no"], default: "no" },
    crucibleNo: { type: String },
    fibres: [{
      id: { type: Number },
      name: { type: String },
      morphology: { type: String },
      disintegrates: { type: String },
      riLiquid: { type: String },
      colour: { type: String },
      pleochrism: { type: String },
      birefringence: { type: String },
      extinction: { type: String },
      signOfElongation: { type: String },
      fibreParallel: { type: String },
      fibrePerpendicular: { type: String },
      result: { type: String }
    }],
    finalResult: { type: String },
    traceAsbestos: { type: String, enum: ["yes", "no"], default: "no" },
    traceAsbestosContent: { type: String },
    traceCount: { type: String },
    comments: { type: String },
    analysedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    analysedAt: { type: Date },
    isAnalysed: { type: Boolean, default: false }
  },
  
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

// Pre-save hook to handle conditional validation for visually assessed items
AssessmentItemSchema.pre('validate', function(next) {
  // Lead assessment items (materialType used as sample type: Paint, Dust, Soil) – skip asbestos validation
  const leadSampleTypes = ['paint', 'paint-xrf', 'dust', 'soil'];
  const materialLower = (this.materialType || '').toString().toLowerCase().trim();
  if (leadSampleTypes.includes(materialLower)) {
    return next();
  }

  const isVisuallyAssessedNonAsbestos = 
    this.asbestosContent === "Visually Assessed as Non-asbestos" ||
    this.asbestosContent === "Visually Assessed as Non-Asbestos";
  const isVisuallyAssessedAsbestos = this.asbestosContent === "Visually Assessed as Asbestos";
  const isVisuallyAssessed = isVisuallyAssessedNonAsbestos || isVisuallyAssessedAsbestos;
  
  // For visually assessed non-asbestos items, these fields are not required
  if (isVisuallyAssessedNonAsbestos) {
    // Allow these fields to be null/empty for visually assessed non-asbestos items
    if (this.sampleReference === "" || this.sampleReference === null || this.sampleReference === undefined) {
      this.sampleReference = null;
    }
    if (this.asbestosType === "" || this.asbestosType === null || this.asbestosType === undefined) {
      this.asbestosType = null;
    }
    if (this.condition === "" || this.condition === null || this.condition === undefined) {
      this.condition = null;
    }
    if (this.risk === "" || this.risk === null || this.risk === undefined) {
      this.risk = null;
    }
  } else if (isVisuallyAssessedAsbestos) {
    // For visually assessed asbestos items, sampleReference is not required, but other fields are
    if (this.sampleReference === "" || this.sampleReference === null || this.sampleReference === undefined) {
      this.sampleReference = null;
    }
    if (!this.asbestosType || this.asbestosType.trim() === "") {
      return next(new Error('Asbestos Type is required for visually assessed asbestos items'));
    }
    if (!this.condition || this.condition.trim() === "") {
      return next(new Error('Condition is required for visually assessed asbestos items'));
    }
    if (!this.risk || this.risk.trim() === "") {
      return next(new Error('Risk is required for visually assessed asbestos items'));
    }
  } else {
    // For regular ACM items (with sample reference), all fields are required
    if (!this.sampleReference || this.sampleReference.trim() === "") {
      return next(new Error('Sample Reference is required for ACM items'));
    }
    if (!this.asbestosType || this.asbestosType.trim() === "") {
      return next(new Error('Asbestos Type is required for ACM items'));
    }
    if (!this.condition || this.condition.trim() === "") {
      return next(new Error('Condition is required for ACM items'));
    }
    if (!this.risk || this.risk.trim() === "") {
      return next(new Error('Risk is required for ACM items'));
    }
  }
  
  next();
});

const AsbestosAssessmentSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  assessorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // Distinguishes standard asbestos assessments from residential asbestos assessments and lead assessments (separate job lists and flows)
  jobType: {
    type: String,
    enum: ['asbestos-assessment', 'residential-asbestos', 'lead-assessment'],
    default: 'asbestos-assessment',
  },
  LAA: { type: String }, // Licensed Asbestos Assessor name (asbestos)
  // Lead assessment fields
  assessmentType: [{ type: String, enum: ['paint', 'paint-xrf', 'dust', 'soil'] }], // Lead: paint, XRF paint, dust, soil (multi-select)
  consultantId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Lead: consultant (active app user)
  state: { type: String, enum: ['ACT', 'NSW', 'Commonwealth'] }, // State (ACT, NSW or Commonwealth)
  secondaryHeader: { type: String }, // Optional secondary header beneath project site name on cover page
  intrusiveness: { type: String, enum: ['non-intrusive', 'intrusive'], default: 'non-intrusive' }, // Residential: Non-intrusive (default) or Intrusive – affects PDF report
  assessmentDate: { type: Date, required: true },
  status: { 
    type: String, 
    default: 'in-progress',
    enum: ['in-progress', 'site-works-complete', 'samples-with-lab', 'sample-analysis-complete', 'report-ready-for-review', 'complete']
  },
  samplesReceivedDate: { type: Date }, // Date when samples were submitted to lab (set when "Submit samples to lab" modal is confirmed)
  submittedBy: { type: String }, // Name of person who submitted samples to lab
  samplesSubmittedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // User who submitted samples (for notification when analysis complete)
  turnaroundTime: { type: String }, // Turnaround time for analysis (e.g., "3 day", "24 hours", or custom value)
  analysisDueDate: { type: Date }, // Date and time when analysis is due (calculated from turnaround time)
  labSamplesStatus: { type: String, enum: ['samples-in-lab', 'analysis-complete'] }, // L&D supplied jobs table status only (independent of assessment workflow status)
  noSamplesCollected: { type: Boolean, default: false }, // When true, assessment was finalised without sending samples to lab (visual inspection only)
  analyst: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Analyst for all samples in this assessment
  items: { type: [AssessmentItemSchema], default: [] },
  assessmentScope: [{ type: String }], // Array of scope items for the assessment
  /** Lead jobs only: planned scope by sample type, e.g. { paint: [{ roomArea, locations }], dust: [...], ... } */
  leadAssessmentScope: { type: mongoose.Schema.Types.Mixed },
  /** Lead assessments: per-type discussion text keyed by paint|dust|soil. */
  leadDiscussionConclusionsByType: { type: mongoose.Schema.Types.Mixed },
  jobSpecificExclusions: { type: String }, // Job-specific exclusions/caveats for the assessment report
  discussionConclusions: { type: String }, // Discussion and conclusions text for the assessment report
  notes: { type: String }, // Optional internal notes for the assessment
  analysisCertificate: { type: Boolean, default: false },
  analysisCertificateFile: { type: String },
  sitePlan: { type: Boolean, default: false },
  sitePlanFile: { type: String }, // Will store the file path or base64 data
  sitePlanSource: {
    type: String,
    enum: ["uploaded", "drawn", null],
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
  /** Asbestos/residential assessments: multiple appendix site plans (array order = PDF order). */
  sitePlanAppendices: [{
    sitePlan: { type: Boolean, default: true },
    sitePlanFile: { type: String },
    sitePlanSource: { type: String, enum: ['uploaded', 'drawn'] },
    sitePlanLegend: [{ color: String, description: String }],
    sitePlanLegendTitle: { type: String },
    sitePlanFigureTitle: { type: String },
  }],
  /** Lead assessments: multiple appendix site plans (with optional sample markers baked into image). */
  leadSitePlanAppendices: [{
    sitePlan: { type: Boolean, default: true },
    sitePlanFile: { type: String },
    sitePlanSource: { type: String, enum: ['uploaded', 'drawn'] },
    sitePlanLegend: [{ color: String, description: String }],
    sitePlanLegendTitle: { type: String },
    sitePlanFigureTitle: { type: String },
  }],
  /** Lead assessments: plans illustrating assessment areas (no map layer / sample tools in UI). */
  leadAssessmentPlanAppendices: [{
    sitePlan: { type: Boolean, default: true },
    sitePlanFile: { type: String },
    sitePlanSource: { type: String, enum: ['uploaded', 'drawn'] },
    sitePlanLegend: [{ color: String, description: String }],
    sitePlanLegendTitle: { type: String },
    sitePlanFigureTitle: { type: String },
  }],
  fibreAnalysisReport: { type: String }, // Base64 PDF data for fibre analysis report
  reportApprovedBy: { type: String }, // Fibre ID report approval (lab analyst)
  reportIssueDate: { type: Date }, // Date when report was issued/approved
  reportAuthorisedBy: { type: String }, // Assessment report authorisation (final sign-off) - distinct from reportApprovedBy
  reportAuthorisedAt: { type: Date }, // Date when report was authorised
  /** Frozen assessment report reference = first-authorisation filename (no .pdf, no revX). */
  reportReference: { type: String },
  /** Frozen Fibre ID report reference = first Fibre ID approval filename (no .pdf, no revX). */
  fibreIdReportReference: { type: String },
  authorisationRequestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // User who requested authorisation (send-for-authorisation)
  reportViewedAt: { type: Date }, // When Fibre ID report was viewed (L&D Supplied Jobs – used to show Authorise / Send for Authorisation)
  archived: { type: Boolean, default: false }, // When true, job is removed from the assessment table (completed)
  deletedAt: { type: Date, required: false, default: null }, // Soft delete; when set, excluded from lists and restorable from archived data page
  revision: { type: Number, default: 0 }, // Report revision number
  // Persisted assessment report PDF (async generation)
  pdfBuffer: { type: Buffer, required: false },
  pdfReadyAt: { type: Date, required: false },
  pdfFilename: { type: String, required: false },
  // Legislation snapshot at job creation (state-specific, from report template); used for {LEGISLATION} in PDFs
  legislation: [{
    _id: String,
    text: String,
    legislationTitle: String,
    jurisdiction: String,
  }],
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

// Ensure updatedAt is set on every save (covers all doc.save() paths)
AsbestosAssessmentSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

// Ensure updatedAt is set on every findByIdAndUpdate/findOneAndUpdate (covers all query-based updates)
AsbestosAssessmentSchema.pre('findOneAndUpdate', function (next) {
  const update = this.getUpdate();
  if (update && typeof update === 'object') {
    const now = new Date();
    if (update.$set && typeof update.$set === 'object') {
      update.$set.updatedAt = now;
    } else if (Object.keys(update).some((k) => k.startsWith('$'))) {
      // Update uses operators ($push, $pull, etc.); add $set.updatedAt
      update.$set = update.$set || {};
      update.$set.updatedAt = now;
    } else {
      update.updatedAt = now;
    }
  }
  next();
});

AsbestosAssessmentSchema.index(
  { jobType: 1, samplesReceivedDate: 1, archived: 1, deletedAt: 1 },
  { name: 'asbestosAssessment_list_summary' },
);

// Covered by the residential table query so MongoDB can return the row without opening the assessment document (items/photos).
AsbestosAssessmentSchema.index(
  {
    jobType: 1,
    projectId: 1,
    assessmentDate: 1,
    status: 1,
    reportAuthorisedBy: 1,
    archived: 1,
    deletedAt: 1,
    pdfReadyAt: 1,
    pdfFilename: 1,
    authorisationRequestedBy: 1,
    noSamplesCollected: 1,
    LAA: 1,
    state: 1,
    intrusiveness: 1,
    _id: 1,
  },
  { name: 'asbestosAssessment_residential_table' },
);

// Covered by the L&D supplied jobs table so sample items and photos are not read with the row.
AsbestosAssessmentSchema.index(
  {
    jobType: 1,
    projectId: 1,
    samplesReceivedDate: 1,
    status: 1,
    labSamplesStatus: 1,
    analysisDueDate: 1,
    turnaroundTime: 1,
    reportApprovedBy: 1,
    reportAuthorisedBy: 1,
    reportViewedAt: 1,
    authorisationRequestedBy: 1,
    archived: 1,
    deletedAt: 1,
    _id: 1,
  },
  { name: 'asbestosAssessment_ld_table' },
);

// Covered by the asbestos assessment jobs table. Every selected field is here so MongoDB
// does not open the assessment document (items, photographs, pdfBuffer).
AsbestosAssessmentSchema.index(
  {
    jobType: 1,
    projectId: 1,
    assessmentDate: 1,
    status: 1,
    LAA: 1,
    state: 1,
    secondaryHeader: 1,
    intrusiveness: 1,
    consultantId: 1,
    reportApprovedBy: 1,
    reportAuthorisedBy: 1,
    reportIssueDate: 1,
    reportViewedAt: 1,
    authorisationRequestedBy: 1,
    noSamplesCollected: 1,
    samplesReceivedDate: 1,
    labSamplesStatus: 1,
    analysisDueDate: 1,
    turnaroundTime: 1,
    pdfReadyAt: 1,
    pdfFilename: 1,
    updatedAt: 1,
    archived: 1,
    deletedAt: 1,
    _id: 1,
  },
  { name: 'asbestosAssessment_jobs_table' },
);

// Covered by the project close check. Keeps items, photos, and pdfBuffer off disk.
AsbestosAssessmentSchema.index(
  {
    projectId: 1,
    deletedAt: 1,
    archived: 1,
    status: 1,
    reportAuthorisedBy: 1,
    jobType: 1,
    assessmentDate: 1,
    LAA: 1,
    state: 1,
  },
  { name: 'asbestosAssessment_open_check' },
);

module.exports = mongoose.model('AsbestosAssessment', AsbestosAssessmentSchema); 