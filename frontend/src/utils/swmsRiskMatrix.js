export const PROBABILITY_OPTIONS = [
  { value: 1, label: "Almost Certain" },
  { value: 2, label: "Unusual but Possible" },
  { value: 3, label: "Remotely Possible" },
  { value: 4, label: "Not Likely" },
  { value: 5, label: "Practically Impossible" },
];

export const SEVERITY_OPTIONS = [
  { value: 1, label: "Multiple Fatalities" },
  { value: 2, label: "Fatality" },
  { value: 3, label: "Serious Injury" },
  { value: 4, label: "Casualty Treatment" },
  { value: 5, label: "First Aid Treatment" },
];

// Severity is the row, probability is the column. A lower score is a higher risk.
export const RISK_MATRIX_SCORES = {
  1: { 1: 1, 2: 2, 3: 4, 4: 7, 5: 11 },
  2: { 1: 3, 2: 5, 3: 8, 4: 12, 5: 16 },
  3: { 1: 6, 2: 9, 3: 13, 4: 17, 5: 20 },
  4: { 1: 10, 2: 14, 3: 18, 4: 21, 5: 23 },
  5: { 1: 15, 2: 19, 3: 22, 4: 24, 5: 25 },
};

export const ratingForScore = (score) => {
  if (score <= 6) return "High";
  if (score <= 15) return "Medium";
  return "Low";
};

export const RATING_COLOURS = {
  Low: { backgroundColor: "#2e7d32", color: "#ffffff" },
  Medium: { backgroundColor: "#f9a825", color: "#1a1a1a" },
  High: { backgroundColor: "#c62828", color: "#ffffff" },
  Extreme: { backgroundColor: "#c62828", color: "#ffffff" },
};

const parseLevel = (value) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 5) return null;
  return number;
};

export const getSwmsRiskRating = (probability, severity) => {
  const p = parseLevel(probability);
  const s = parseLevel(severity);
  const score = p && s ? RISK_MATRIX_SCORES[s][p] : null;
  if (!score) return null;
  return {
    probability: p,
    severity: s,
    score,
    rating: ratingForScore(score),
  };
};
