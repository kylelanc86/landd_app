const SCORES = {
  1: { 1: 1, 2: 2, 3: 4, 4: 7, 5: 11 },
  2: { 1: 3, 2: 5, 3: 8, 4: 12, 5: 16 },
  3: { 1: 6, 2: 9, 3: 13, 4: 17, 5: 20 },
  4: { 1: 10, 2: 14, 3: 18, 4: 21, 5: 23 },
  5: { 1: 15, 2: 19, 3: 22, 4: 24, 5: 25 },
};

const ratingForScore = (score) => {
  if (score <= 6) return 'High';
  if (score <= 15) return 'Medium';
  return 'Low';
};

const parseLevel = (value) => {
  if (value === '' || value === null || value === undefined) return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 5) return null;
  return number;
};

// Severity is the row and probability is the column, matching the company SWMS.
// A lower score is a higher risk: high 1–6, medium 7–15, low 16–25.
const getSwmsRiskRating = (probability, severity) => {
  const p = parseLevel(probability);
  const s = parseLevel(severity);
  const score = p && s ? SCORES[s][p] : null;
  if (!score) return null;
  return {
    probability: p,
    severity: s,
    score,
    rating: ratingForScore(score),
  };
};

module.exports = {
  getSwmsRiskRating,
  parseLevel,
};
