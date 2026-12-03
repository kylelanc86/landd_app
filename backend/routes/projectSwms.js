const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Project = require('../models/Project');
const ProjectSwms = require('../models/ProjectSwms');
const SwmsCategory = require('../models/SwmsCategory');
const auth = require('../middleware/auth');
const { getSwmsRiskRating, parseLevel } = require('../utils/swmsRiskMatrix');
const { HIGH_RISK_ACTIVITIES, PPE_OPTIONS } = require('../utils/swmsOptions');

const loadCategoriesInOrder = async (categoryIds) => {
  if (!categoryIds?.length) return [];
  const categories = await SwmsCategory.find({
    _id: { $in: categoryIds },
    isActive: true,
  });
  const byId = new Map(categories.map((category) => [String(category._id), category]));
  return categoryIds
    .map((id) => byId.get(String(id)))
    .filter(Boolean);
};

const asBool = (value) => value === true;

const cleanText = (value, max) => String(value || '').trim().slice(0, max);

const asObjectId = (value) => {
  const text = String(value || '').trim();
  return mongoose.Types.ObjectId.isValid(text) ? text : '';
};

const normaliseAllowed = (values, allowed) => {
  if (!Array.isArray(values)) return [];
  const selected = new Set();
  values.forEach((value) => {
    const text = String(value || '').trim();
    if (text && allowed.includes(text)) selected.add(text);
  });
  return allowed.filter((item) => selected.has(item));
};

const toRisk = (risk) => {
  const probability = parseLevel(risk?.probability);
  const severity = parseLevel(risk?.severity);
  const calculated = probability && severity
    ? getSwmsRiskRating(probability, severity)
    : null;

  return {
    ...(probability ? { probability } : {}),
    ...(severity ? { severity } : {}),
    ...(calculated
      ? { score: calculated.score, rating: calculated.rating }
      : { rating: '' }),
  };
};

const normaliseItems = (items, categoryIds) => {
  if (!Array.isArray(items)) return [];
  const allowedCategories = new Set(categoryIds);

  return items
    .map((item) => {
      const categoryId = asObjectId(item?.categoryId);
      const sourceItemId = asObjectId(item?.sourceItemId);
      return {
        ...(categoryId && allowedCategories.has(categoryId) ? { categoryId } : {}),
        ...(sourceItemId ? { sourceItemId } : {}),
        procedure: cleanText(item?.procedure || item?.text, 4000),
        hazard: cleanText(item?.hazard, 2000),
        riskBefore: toRisk(item?.riskBefore),
        control: cleanText(item?.control, 4000),
        riskAfter: toRisk(item?.riskAfter),
        responsibility: cleanText(item?.responsibility, 500),
      };
    })
    .filter((item) => (
      item.procedure
      || item.hazard
      || item.control
      || item.responsibility
      || item.riskBefore.probability
      || item.riskBefore.severity
      || item.riskAfter.probability
      || item.riskAfter.severity
      || item.sourceItemId
    ))
    .slice(0, 300)
    .map((item, index) => ({
      ...item,
      itemNumber: index + 1,
    }));
};

const presentItem = (item) => ({
  _id: item._id ? String(item._id) : undefined,
  itemNumber: item.itemNumber,
  categoryId: item.categoryId ? String(item.categoryId) : '',
  sourceItemId: item.sourceItemId ? String(item.sourceItemId) : '',
  procedure: item.procedure || '',
  hazard: item.hazard || '',
  riskBefore: item.riskBefore || {},
  control: item.control || '',
  riskAfter: item.riskAfter || {},
  responsibility: item.responsibility || '',
});

const initialsFor = (firstName, lastName) => {
  const letters = `${String(firstName || '').trim().charAt(0)}${String(lastName || '').trim().charAt(0)}`;
  return letters.toUpperCase();
};

const presentSignatures = (doc) => (doc?.signatures || []).map((entry) => {
  const user = entry.user && typeof entry.user === 'object' ? entry.user : null;
  const firstName = user?.firstName || '';
  const lastName = user?.lastName || '';
  return {
    userId: String(user?._id || entry.user || ''),
    firstName,
    lastName,
    initials: initialsFor(firstName, lastName) || '?',
    signedAt: entry.signedAt || null,
  };
});

const toPayload = async (doc) => {
  if (doc?.populate) {
    await doc.populate('signatures.user', 'firstName lastName');
  }
  const categoryIds = (doc?.categoryIds || []).map((id) => String(id));
  const categories = await loadCategoriesInOrder(categoryIds);
  const savedIds = categories.map((category) => String(category._id));
  return {
    exists: Boolean(doc),
    project: doc ? String(doc.project) : null,
    categoryIds: savedIds,
    categoryNames: categories.map((category) => category.name),
    workingAtHeights: Boolean(doc?.workingAtHeights),
    confinedSpaces: Boolean(doc?.confinedSpaces),
    preparedBy: doc?.preparedBy || '',
    equipment: doc?.equipment || '',
    highRiskActivities: doc?.highRiskActivities || [],
    ppe: doc?.ppe || [],
    items: (doc?.items || []).map(presentItem),
    siteItems: (doc?.siteItems || []).map(presentItem),
    formSaved: Boolean(doc?.formSaved),
    status: doc?.status === 'finalised' ? 'finalised' : 'in_development',
    finalisedAt: doc?.finalisedAt || null,
    signatures: presentSignatures(doc),
  };
};

const normaliseCategoryIds = async (ids) => {
  if (!Array.isArray(ids)) return [];
  const unique = [];
  const seen = new Set();
  ids.forEach((id) => {
    const text = String(id || '').trim();
    if (!mongoose.Types.ObjectId.isValid(text) || seen.has(text)) return;
    seen.add(text);
    unique.push(text);
  });
  if (!unique.length) return [];
  const found = await SwmsCategory.find({
    _id: { $in: unique },
    isActive: true,
  }).select('_id');
  const active = new Set(found.map((category) => String(category._id)));
  return unique.filter((id) => active.has(id));
};

router.get('/:projectId', auth, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.projectId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid project id',
      });
    }

    const project = await Project.findById(req.params.projectId).select('_id');
    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found',
      });
    }

    const doc = await ProjectSwms.findOne({ project: project._id });
    res.json({
      success: true,
      data: await toPayload(doc),
    });
  } catch (error) {
    console.error('Error fetching project SWMS:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching project SWMS',
    });
  }
});

router.put('/:projectId', auth, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.projectId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid project id',
      });
    }

    const project = await Project.findById(req.params.projectId).select('_id');
    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found',
      });
    }

    const categoryIds = await normaliseCategoryIds(req.body.categoryIds);
    const existing = await ProjectSwms.findOne({ project: project._id }).select('status');
    const update = {
      $set: {
        categoryIds,
        workingAtHeights: asBool(req.body.workingAtHeights),
        confinedSpaces: asBool(req.body.confinedSpaces),
        preparedBy: cleanText(req.body.preparedBy, 200),
        equipment: cleanText(req.body.equipment, 4000),
        highRiskActivities: normaliseAllowed(req.body.highRiskActivities, HIGH_RISK_ACTIVITIES),
        ppe: normaliseAllowed(req.body.ppe, PPE_OPTIONS),
        items: normaliseItems(req.body.items, categoryIds),
        siteItems: normaliseItems(req.body.siteItems, categoryIds),
        formSaved: true,
        updatedBy: req.user._id,
        ...(existing?.status === 'finalised' ? { signatures: [] } : {}),
      },
      $setOnInsert: {
        project: project._id,
        createdBy: req.user._id,
      },
    };
    let doc;
    try {
      doc = await ProjectSwms.findOneAndUpdate(
        { project: project._id },
        update,
        { new: true, upsert: true, runValidators: true }
      );
    } catch (error) {
      if (error?.code !== 11000) throw error;
      doc = await ProjectSwms.findOneAndUpdate(
        { project: project._id },
        { $set: update.$set },
        { new: true, runValidators: true }
      );
    }

    res.json({
      success: true,
      data: await toPayload(doc),
    });
  } catch (error) {
    console.error('Error saving project SWMS:', error);
    res.status(500).json({
      success: false,
      message: 'Error saving project SWMS',
    });
  }
});

const findProjectSwms = async (projectId) => {
  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    return { error: { status: 400, message: 'Invalid project id' } };
  }
  const project = await Project.findById(projectId).select('_id');
  if (!project) {
    return { error: { status: 404, message: 'Project not found' } };
  }
  const doc = await ProjectSwms.findOne({ project: project._id });
  if (!doc) {
    return { error: { status: 404, message: 'No SWMS has been created for this project' } };
  }
  return { doc };
};

router.post('/:projectId/sign', auth, async (req, res) => {
  try {
    const { doc, error } = await findProjectSwms(req.params.projectId);
    if (error) {
      return res.status(error.status).json({ success: false, message: error.message });
    }

    if (doc.status !== 'finalised') {
      return res.status(400).json({
        success: false,
        message: 'Finalise the SWMS before signing it',
      });
    }

    const userId = String(req.user._id);
    const alreadySigned = (doc.signatures || []).some(
      (entry) => String(entry.user) === userId
    );
    if (!alreadySigned) {
      doc.signatures.push({ user: req.user._id, signedAt: new Date() });
      doc.updatedBy = req.user._id;
      await doc.save();
    }

    res.json({
      success: true,
      data: await toPayload(doc),
    });
  } catch (error) {
    console.error('Error signing project SWMS:', error);
    res.status(500).json({
      success: false,
      message: 'Error signing the SWMS',
    });
  }
});

router.post('/:projectId/finalise', auth, async (req, res) => {
  try {
    const { doc, error } = await findProjectSwms(req.params.projectId);
    if (error) {
      return res.status(error.status).json({ success: false, message: error.message });
    }

    if (doc.status !== 'finalised') {
      doc.status = 'finalised';
      doc.finalisedAt = new Date();
      doc.finalisedBy = req.user._id;
      doc.updatedBy = req.user._id;
      await doc.save();
    }

    res.json({
      success: true,
      data: await toPayload(doc),
    });
  } catch (error) {
    console.error('Error finalising project SWMS:', error);
    res.status(500).json({
      success: false,
      message: 'Error finalising the SWMS',
    });
  }
});

module.exports = router;
