/**
 * Referred vs primary sample helpers for asbestos assessment items.
 *
 * Rules:
 * - isReferred === true → always a referred row (not a real sample)
 * - When multiple items share a sampleReference, only one is the primary sample;
 *   the rest are treated as referred (even if isReferred was wrongly false/undefined)
 * - A lone item with a sampleReference is always the primary sample
 */

const itemIdsEqual = (a, b) => {
  if (a == null || b == null) return false;
  return String(a) === String(b);
};

const sameItem = (a, b) => {
  if (!a || !b) return false;
  if (a === b) return true;
  return itemIdsEqual(a._id, b._id);
};

/**
 * Pick the primary sampled item among rows that share a sample reference.
 * Prefers: not explicitly referred → analysed → sole explicit primary → earliest created.
 */
function pickPrimaryAmongDuplicates(withRef) {
  const group = withRef || [];
  if (group.length === 0) return null;
  if (group.length === 1) return group[0];

  const notMarkedReferred = group.filter((i) => i.isReferred !== true);
  const pool = notMarkedReferred.length > 0 ? notMarkedReferred : group;

  const analysed = pool.find((i) => i.analysisData?.isAnalysed === true);
  if (analysed) return analysed;

  const explicitPrimaries = pool.filter((i) => i.isReferred === false);
  if (explicitPrimaries.length === 1) return explicitPrimaries[0];

  return [...pool].sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime();
    const tb = new Date(b.createdAt || 0).getTime();
    if (ta !== tb) return ta - tb;
    return String(a._id || '').localeCompare(String(b._id || ''));
  })[0];
}

/** Primary (non-referred) item for a sample reference. */
function findPrimarySampledItemForRef(items, ref) {
  const r = String(ref || '').trim();
  if (!r) return null;
  const withRef = (items || []).filter(
    (i) => String(i.sampleReference || '').trim() === r,
  );
  return pickPrimaryAmongDuplicates(withRef);
}

/**
 * True when this row is a referred sample (reference to another item's sample),
 * not a real sample for analysis / chain-of-custody / lab numbering.
 */
function isAssessmentItemReferred(item, items = []) {
  if (!item) return false;
  if (item.isReferred === true) return true;

  const ref = String(item.sampleReference || '').trim();
  if (!ref) return false;

  const withRef = (items || []).filter(
    (i) => String(i.sampleReference || '').trim() === ref,
  );
  if (withRef.length <= 1) return false;

  const primary = pickPrimaryAmongDuplicates(withRef);
  if (!primary) return false;
  return !sameItem(item, primary);
}

/** Unique primary sampled items (one per sample reference), excluding referred rows. */
function getPrimarySampledItems(items, { excludeVisuallyAssessed } = {}) {
  const list = items || [];
  const seen = new Set();
  return list.filter((item) => {
    const ref = String(item.sampleReference || '').trim();
    if (!ref) return false;
    if (
      excludeVisuallyAssessed &&
      typeof excludeVisuallyAssessed === 'function' &&
      excludeVisuallyAssessed(item)
    ) {
      return false;
    }
    if (isAssessmentItemReferred(item, list)) return false;
    if (seen.has(ref)) return false;
    seen.add(ref);
    return true;
  });
}

/**
 * Ensure isReferred flags match primary-vs-referred rules for shared sample refs.
 * Mutates items in place. Returns { items, changed }.
 */
function healReferredFlags(items) {
  const list = items || [];
  let changed = false;

  const byRef = new Map();
  for (const item of list) {
    const ref = String(item.sampleReference || '').trim();
    if (!ref) {
      if (item.isReferred === true) {
        item.isReferred = false;
        changed = true;
      }
      continue;
    }
    if (!byRef.has(ref)) byRef.set(ref, []);
    byRef.get(ref).push(item);
  }

  for (const group of byRef.values()) {
    const primary = pickPrimaryAmongDuplicates(group);
    for (const item of group) {
      const shouldBeReferred = !sameItem(item, primary);
      if (item.isReferred !== shouldBeReferred) {
        item.isReferred = shouldBeReferred;
        changed = true;
      }
    }
  }

  return { items: list, changed };
}

function isVisuallyAssessedAsbestosContent(asbestosContent) {
  const s = String(asbestosContent || '').trim();
  return (
    s === 'Visually Assessed as Non-Asbestos' ||
    s === 'Visually Assessed as Non-asbestos' ||
    s === 'Visually Assessed as Non-ACM' ||
    s === 'Visually Assessed as Asbestos'
  );
}

/** Placeholder ref used while a duplicated sampled item is waiting for a real reference. */
function isTemporaryDuplicateSampleRef(ref) {
  return String(ref || '').trim().toUpperCase().startsWith('LD-DUP-');
}

/** Primary samples that belong on the L&D job. Excludes referred, visually assessed, and temporary duplicate refs. */
function primaryLabSamples(items) {
  return getPrimarySampledItems(items, {
    excludeVisuallyAssessed: (item) => isVisuallyAssessedAsbestosContent(item.asbestosContent),
  }).filter((item) => !isTemporaryDuplicateSampleRef(item.sampleReference));
}

function labSampleRefSet(items) {
  return new Set(
    primaryLabSamples(items)
      .map((item) => String(item.sampleReference || '').trim())
      .filter(Boolean),
  );
}

function samplesHaveBeenSent(job) {
  if (!job || job.noSamplesCollected === true) return false;
  const jobType = job.jobType || 'asbestos-assessment';
  if (jobType !== 'asbestos-assessment' && jobType !== 'residential-asbestos') return false;
  return job.samplesReceivedDate != null || (job.labSamplesStatus != null && job.labSamplesStatus !== '');
}

function assessmentReportIsAuthorised(job) {
  const authorisedBy = job?.reportAuthorisedBy;
  return authorisedBy != null && String(authorisedBy).trim() !== '';
}

/**
 * Lab status follows the current primary samples.
 * Analysis complete only when every current lab sample has been analysed.
 */
function noteLabAnalysisProgress(job) {
  if (!samplesHaveBeenSent(job)) return;
  const samples = primaryLabSamples(job.items || []);
  const allAnalysed = samples.every((item) => item.analysisData?.isAnalysed === true);
  job.labSamplesStatus = allAnalysed ? 'analysis-complete' : 'samples-in-lab';
  if (allAnalysed && job.status === 'samples-with-lab') {
    job.status = 'sample-analysis-complete';
  }
}

/** Stamp lab samples that are not yet marked as sent. */
function stampLabSamples(job, when) {
  const stamp = when ? new Date(when) : new Date();
  let changed = false;
  for (const item of primaryLabSamples(job.items || [])) {
    if (!item.submittedToLabAt) {
      item.submittedToLabAt = stamp;
      changed = true;
    }
  }
  if (changed) job.markModified('items');
  return changed;
}

/**
 * After items change on a job whose samples are already with the lab.
 * previousRefs is the lab sample set from before the mutation.
 * Clears Fibre ID sign-off when the sample set changes, and drops a finalised
 * assessment report back so it can be finalised again. Does not wipe other results
 * and does not return the assessment to in progress.
 */
function applyLabSampleSetChange(job, previousRefs) {
  const nextRefs = labSampleRefSet(job.items || []);
  const before = previousRefs || new Set();
  let changed = false;
  if (before.size !== nextRefs.size) changed = true;
  if (!changed) {
    for (const ref of nextRefs) {
      if (!before.has(ref)) {
        changed = true;
        break;
      }
    }
  }
  if (!changed) return { changed: false };

  if (assessmentReportIsAuthorised(job)) {
    const err = new Error(
      'This assessment report is authorised. Revise the report before adding or removing samples.',
    );
    err.statusCode = 403;
    throw err;
  }

  if (job.reportApprovedBy) {
    job.reportApprovedBy = undefined;
    job.fibreAnalysisReport = undefined;
    job.markModified('reportApprovedBy');
    job.markModified('fibreAnalysisReport');
  }

  if (['report-ready-for-review', 'complete'].includes(job.status)) {
    job.status = 'sample-analysis-complete';
  }

  const added = [...nextRefs].filter((ref) => !before.has(ref));
  if (added.length > 0) {
    const stamp = new Date();
    for (const item of primaryLabSamples(job.items || [])) {
      const ref = String(item.sampleReference || '').trim();
      if (added.includes(ref) && !item.submittedToLabAt) {
        item.submittedToLabAt = stamp;
      }
    }
    job.markModified('items');
  }

  noteLabAnalysisProgress(job);
  return { changed: true };
}

module.exports = {
  pickPrimaryAmongDuplicates,
  findPrimarySampledItemForRef,
  isAssessmentItemReferred,
  getPrimarySampledItems,
  healReferredFlags,
  isVisuallyAssessedAsbestosContent,
  isTemporaryDuplicateSampleRef,
  primaryLabSamples,
  labSampleRefSet,
  samplesHaveBeenSent,
  noteLabAnalysisProgress,
  stampLabSamples,
  applyLabSampleSetChange,
};
