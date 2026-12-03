const mongoose = require('mongoose');

const riskSchema = new mongoose.Schema({
  probability: { type: Number, min: 1, max: 5 },
  severity: { type: Number, min: 1, max: 5 },
  score: { type: Number },
  rating: { type: String, trim: true, default: '' },
}, { _id: false });

const projectSwmsItemSchema = new mongoose.Schema({
  itemNumber: {
    type: Number,
    required: true,
    min: 1,
  },
  categoryId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SwmsCategory',
  },
  sourceItemId: {
    type: mongoose.Schema.Types.ObjectId,
  },
  procedure: {
    type: String,
    trim: true,
    default: '',
    maxlength: 4000,
  },
  hazard: {
    type: String,
    trim: true,
    default: '',
    maxlength: 2000,
  },
  riskBefore: {
    type: riskSchema,
    default: () => ({}),
  },
  control: {
    type: String,
    trim: true,
    default: '',
    maxlength: 4000,
  },
  riskAfter: {
    type: riskSchema,
    default: () => ({}),
  },
  responsibility: {
    type: String,
    trim: true,
    default: '',
    maxlength: 500,
  },
});

const projectSwmsSchema = new mongoose.Schema({
  project: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Project',
    required: true,
    unique: true,
  },
  categoryIds: {
    type: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SwmsCategory',
    }],
    default: [],
  },
  workingAtHeights: {
    type: Boolean,
    default: false,
  },
  confinedSpaces: {
    type: Boolean,
    default: false,
  },
  preparedBy: {
    type: String,
    trim: true,
    default: '',
    maxlength: 200,
  },
  equipment: {
    type: String,
    trim: true,
    default: '',
    maxlength: 4000,
  },
  highRiskActivities: {
    type: [String],
    default: [],
  },
  ppe: {
    type: [String],
    default: [],
  },
  items: {
    type: [projectSwmsItemSchema],
    default: [],
  },
  siteItems: {
    type: [projectSwmsItemSchema],
    default: [],
  },
  // False on older records that only stored the selected categories.
  formSaved: {
    type: Boolean,
    default: false,
  },
  status: {
    type: String,
    enum: ['in_development', 'finalised'],
    default: 'in_development',
  },
  finalisedAt: {
    type: Date,
  },
  finalisedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  signatures: {
    type: [{
      user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
      },
      signedAt: {
        type: Date,
        default: Date.now,
      },
    }],
    default: [],
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
}, {
  timestamps: true,
});

module.exports = mongoose.model('ProjectSwms', projectSwmsSchema);
