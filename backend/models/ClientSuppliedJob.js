const mongoose = require('mongoose');

const clientSuppliedJobSchema = new mongoose.Schema({
  projectId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Project',
    required: true
  },
  jobNumber: {
    type: String,
    trim: true
  },
  status: {
    type: String,
    enum: ['In Progress', 'Analysis Complete', 'Completed'],
    default: 'In Progress'
  },
  jobType: {
    type: String,
    enum: ['Fibre ID', 'Fibre Count'],
    default: 'Fibre ID'
  },
  supplyType: {
    type: String,
    enum: ['client', 'ld'],
    default: 'client'
  },
  // Optional link for L&D supplied rows derived from asbestos/residential assessments.
  linkedAssessmentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'AsbestosAssessment'
  },
  linkedAssessmentJobType: {
    type: String,
    enum: ['asbestos-assessment', 'residential-asbestos', 'lead-assessment']
  },
  analyst: {
    type: String,
    trim: true
  },
  analysisDate: {
    type: Date
  },
  sampleCount: {
    type: Number,
    default: 0
  },
  sampleReceiptDate: {
    type: Date,
    required: true
  },
  turnaroundTime: {
    type: String,
    trim: true
  },
  analysisDueDate: {
    type: Date
  },
  sampledBy: {
    type: String,
    trim: true
  },
  archived: {
    type: Boolean,
    default: false
  },
  archivedAt: {
    type: Date
  },
  reportApprovedBy: {
    type: String,
    required: false
  },
  reportIssueDate: {
    type: Date,
    required: false
  },
  /** Frozen authorised filename without .pdf / revX (set on first authorisation). */
  reportReference: {
    type: String,
    required: false
  },
  authorisationRequestedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false
  },
  authorisationRequestedByEmail: {
    type: String,
    required: false
  },
  reportViewedAt: {
    type: Date,
    required: false
  },
  revision: {
    type: Number,
    default: 0
  },
  // Legacy: single object { fileName, fileType, uploadedAt, data }. New: array of { fileName, fileType, uploadedAt, data, fileSizeBytes }
  chainOfCustody: {
    type: mongoose.Schema.Types.Mixed
  },
  samples: [{
    labReference: {
      type: String,
      required: true,
      trim: true
    },
    clientReference: {
      type: String,
      required: true,
      trim: true
    },
    cowlNumber: {
      type: String,
      trim: true,
      default: ""
    },
    sampleDescription: {
      type: String,
      trim: true,
      default: ""
    },
    ashingReference: {
      type: String,
      trim: true,
      default: ""
    },
    analysisResult: {
      type: String,
      default: 'Pending'
    },
    analysisData: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    analysedBy: {
      type: mongoose.Schema.Types.Mixed,
      ref: 'User'
    },
    analysedAt: {
      type: Date
    },
    analysisDueDate: {
      type: Date
    },
    createdAt: {
      type: Date,
      default: Date.now
    },
    updatedAt: {
      type: Date,
      default: Date.now
    }
  }],
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Update the updatedAt timestamp before saving
clientSuppliedJobSchema.pre('save', function(next) {
  this.updatedAt = Date.now();

  if (this.jobNumber === null || this.jobNumber === undefined || this.jobNumber === '') {
    this.jobNumber = undefined;
  }

  next();
});

// Create indexes
clientSuppliedJobSchema.index({ projectId: 1 });
// Covered by the project close check so sample bodies and chain-of-custody files stay on disk.
clientSuppliedJobSchema.index(
  {
    projectId: 1,
    archived: 1,
    status: 1,
    supplyType: 1,
    linkedAssessmentId: 1,
    jobType: 1,
    jobNumber: 1,
    sampleReceiptDate: 1,
  },
  { name: 'clientSuppliedJob_open_check_v2' },
);
clientSuppliedJobSchema.index({ status: 1 });
clientSuppliedJobSchema.index(
  { archived: 1, status: 1, projectId: 1 },
  { name: 'clientSuppliedJob_archived_status' },
);
clientSuppliedJobSchema.index(
  {
    supplyType: 1,
    archived: 1,
    projectId: 1,
    status: 1,
    jobType: 1,
    sampleReceiptDate: 1,
    analysisDueDate: 1,
    reportApprovedBy: 1,
    reportViewedAt: 1,
    authorisationRequestedBy: 1,
    linkedAssessmentId: 1,
    _id: 1,
  },
  { name: 'clientSuppliedJob_ld_table' },
);
clientSuppliedJobSchema.index(
  { jobNumber: 1 },
  {
    unique: true,
    name: 'clientSuppliedJob_jobNumber_unique',
    partialFilterExpression: {
      $and: [
        { jobNumber: { $exists: true } },
        { jobNumber: { $type: 'string' } },
        { jobNumber: { $gt: '' } }
      ]
    }
  }
);

module.exports = mongoose.model('ClientSuppliedJob', clientSuppliedJobSchema); 