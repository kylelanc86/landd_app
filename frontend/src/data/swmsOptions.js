// Keep this file in sync with backend/utils/swmsOptions.js.

export const HAZARD_TYPES = [
  "Asbestos",
  "Lead Paint/Dust",
  "Mould",
  "Silica",
];

// Project job categories use longer names. Match them to a hazard type by keyword.
export const hazardTypesFromCategories = (categories = []) => {
  const found = new Set();
  categories.forEach((category) => {
    const text = String(category || "");
    if (/asbestos/i.test(text)) found.add("Asbestos");
    if (/lead/i.test(text)) found.add("Lead Paint/Dust");
    if (/mould|mold|moisture/i.test(text)) found.add("Mould");
    if (/silica/i.test(text)) found.add("Silica");
  });
  return found;
};

export const HIGH_RISK_ACTIVITIES = [
  "involves a risk of a person falling more than 2m",
  "is carried out on a telecommunication tower",
  "involves demolition of an element of a structure that is load-bearing or otherwise related to the physical integrity of the structure",
  "involves, or is likely to involve, the disturbance of asbestos",
  "involves structural alterations or repairs that require temporary support to prevent collapse",
  "is carried out in or near a confined space",
  "is carried out in or near: a shaft or trench with an excavated depth greater than 1.5m; or a tunnel",
  "involves the use of explosives",
  "is carried out on or near pressurised gas distribution mains or piping",
  "is carried out on or near chemical, fuel or refrigerant lines",
  "is carried out on or near energised electrical installations or services",
  "is carried out in an area that may have a contaminated or flammable atmosphere",
  "involves tilt-up or precast concrete",
  "is carried out on, in or adjacent to a road, railway (including light rail), shipping lane or other traffic corridor that is in use by traffic other than pedestrians",
  "is carried out in an area at a workplace in which there is any movement of powered mobile plant",
  "is carried out in an area in which there are artificial extremes of temperature",
  "is carried out in or near water or other liquid that involves a risk of drowning",
  "involves diving work",
  "involves processing crystalline silica material using a power tool or another mechanical method (ACT only)",
];

export const REQUIRED_PPE = [
  "Work Wear",
  "Hi Vis",
  "Safety Boots",
  "Hard Hat",
];

export const TASK_SPECIFIC_PPE = [
  "Hearing Protection",
  "Safety Glasses",
  "Protective Gloves",
  "Dust Mask",
  "Respirator Mask",
  "Safety Harness",
];

export const PPE_OPTIONS = [...REQUIRED_PPE, ...TASK_SPECIFIC_PPE];

export const MANDATORY_QUALIFICATIONS = [
  "CPCWHS1001 — Prepare to work safely in the construction industry",
  "11084NAT — Course in Asbestos Awareness (ACT only)",
  "10830NAT — Course in Crystalline Silica Exposure Prevention (ACT only)",
];

export const ROLE_QUALIFICATIONS = [
  {
    activity: "involves a risk of a person falling more than 2m",
    text: "RIIWHS204E — Work safely at heights",
  },
  {
    activity: "involves, or is likely to involve, the disturbance of asbestos",
    text: "Asbestos-related tasks are carried out, or supervised, by a licensed asbestos assessor, including a person in training",
  },
];
