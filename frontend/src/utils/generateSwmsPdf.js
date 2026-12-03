import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  HIGH_RISK_ACTIVITIES,
  MANDATORY_QUALIFICATIONS,
  ROLE_QUALIFICATIONS,
} from "../data/swmsOptions";
import {
  PROBABILITY_OPTIONS,
  SEVERITY_OPTIONS,
  RISK_MATRIX_SCORES,
  getSwmsRiskRating,
  ratingForScore,
} from "./swmsRiskMatrix";

const COMPANY = {
  name: "Lancaster & Dickenson Consulting Pty Ltd",
  shortName: "LANCASTER & DICKENSON CONSULTING PTY LTD",
  address: "Unit 4, 6 Dacre Street, Mitchell ACT 2911",
  abn: "74 169 785 915",
  phone: "(02) 6241 2779",
  email: "enquiries@landd.com.au",
};

const STANDARDS = [
  "Work Health and Safety Act 2011",
  "Work Health and Safety Regulation 2011",
  "How to Manage and Control Asbestos in the Workplace (Code of Practice)",
  "Workplace exposure standards for airborne contaminants",
];

const CONTROL_HIERARCHY = [
  ["Elimination", "Remove the hazard"],
  ["Substitution", "Use items less hazardous"],
  ["Isolate", "Barriers to shield or isolate"],
  ["Engineer", "Design and install to counteract the hazard"],
  ["Administrate", "Implement procedures to minimise exposure"],
  ["PPE", "Wearing of protective clothing and equipment"],
];

const RATING_RGB = {
  High: { fill: [198, 40, 40], text: [255, 255, 255] },
  Medium: { fill: [249, 168, 37], text: [55, 55, 55] },
  Low: { fill: [46, 125, 50], text: [255, 255, 255] },
};

const GREY = {
  text: [88, 94, 100],
  heading: [72, 78, 84],
  muted: [120, 126, 132],
  headFill: [242, 244, 246],
  line: [214, 218, 222],
  rule: [186, 192, 198],
  selected: [108, 114, 120],
  group: [246, 247, 248],
};

const MARGIN = { left: 14, right: 14, top: 18, bottom: 14 };

const fontBaseUrl = () => (
  window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
    ? "http://localhost:3000"
    : window.location.origin
);

const fontToBase64 = async (fileName) => {
  const response = await fetch(`${fontBaseUrl()}/fonts/static/${fileName}`);
  if (!response.ok) {
    throw new Error(`Could not load ${fileName}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
};

const registerGothic = async (doc) => {
  const regular = await fontToBase64("Gothic-Regular.ttf");
  const bold = await fontToBase64("Gothic-Bold.ttf");
  doc.addFileToVFS("Gothic-Regular.ttf", regular);
  doc.addFont("Gothic-Regular.ttf", "Gothic", "normal");
  doc.addFileToVFS("Gothic-Bold.ttf", bold);
  doc.addFont("Gothic-Bold.ttf", "Gothic", "bold");
  doc.setFont("Gothic", "normal");
};

const formatDate = (value) => {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-AU");
};

const clientName = (project) => {
  if (!project?.client) return "";
  if (typeof project.client === "string") return project.client;
  return project.client.name || "";
};

const riskLabel = (risk) => {
  const calculated = getSwmsRiskRating(risk?.probability, risk?.severity);
  const rating = calculated?.rating || risk?.rating;
  const score = calculated?.score || risk?.score;
  if (!rating) return "—";
  return score ? `${rating} (${score})` : rating;
};

const bulletList = (items) => (items?.length ? items.map((item) => `• ${item}`).join("\n") : "—");

const downloadSwmsPdf = async ({ project, swms }) => {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  let fontFamily = "helvetica";
  try {
    await registerGothic(doc);
    fontFamily = "Gothic";
  } catch (error) {
    console.warn("Gothic font could not be loaded for the SWMS PDF.", error);
  }
  const pageWidth = doc.internal.pageSize.getWidth();
  const preparedBy = swms?.preparedBy || "—";
  const issueDate = formatDate(swms?.finalisedAt);
  const selectedActivities = new Set(swms?.highRiskActivities || []);
  const categoryNameById = new Map(
    (swms?.categoryIds || []).map((id, index) => [String(id), swms?.categoryNames?.[index] || ""])
  );

  const licences = [
    ...MANDATORY_QUALIFICATIONS,
    ...ROLE_QUALIFICATIONS
      .filter((item) => selectedActivities.has(item.activity))
      .map((item) => item.text),
  ];

  let y = MARGIN.top;

  const pageHeight = () => doc.internal.pageSize.getHeight();

  const paintHeader = () => {
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(13);
    doc.setTextColor(...GREY.heading);
    doc.text("Safe Work Method Statement", MARGIN.left, 11);
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(9);
    doc.setTextColor(...GREY.muted);
    doc.text(`SWMS Issue Date: ${issueDate}`, pageWidth - MARGIN.right, 11, { align: "right" });
    doc.setDrawColor(...GREY.line);
    doc.setLineWidth(0.4);
    doc.line(MARGIN.left, 14.5, pageWidth - MARGIN.right, 14.5);
  };

  const ensure = (height) => {
    if (y + height <= pageHeight() - 14) return;
    doc.addPage();
    y = MARGIN.top;
  };

  const heading = (text) => {
    ensure(10);
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(12);
    doc.setTextColor(...GREY.heading);
    doc.text(text, MARGIN.left, y);
    y += 6;
  };

  const roundTable = (startY) => {
    const table = doc.lastAutoTable;
    if (!table || (table.pageCount || 1) > 1) return;
    const radius = 2.5;
    doc.setDrawColor(...GREY.rule);
    doc.setLineWidth(0.45);
    doc.roundedRect(
      MARGIN.left,
      startY,
      pageWidth - MARGIN.left - MARGIN.right,
      table.finalY - startY,
      radius,
      radius,
      "S"
    );
  };

  const runTable = (options) => {
    const startY = options.startY || y;
    autoTable(doc, {
      ...options,
      startY,
      margin: MARGIN,
      styles: {
        font: fontFamily,
        fontSize: 9,
        cellPadding: 2.1,
        textColor: GREY.text,
        lineColor: GREY.line,
        lineWidth: 0.15,
        valign: "middle",
        ...(options.styles || {}),
      },
      headStyles: {
        font: fontFamily,
        fontStyle: "bold",
        fillColor: GREY.headFill,
        textColor: GREY.heading,
        lineWidth: 0,
        ...(options.headStyles || {}),
      },
      bodyStyles: {
        font: fontFamily,
        ...(options.bodyStyles || {}),
      },
      theme: options.theme || "grid",
    });
    roundTable(startY);
    y = doc.lastAutoTable.finalY + 6;
  };

  heading("Consultancy SWMS");
  doc.setFont(fontFamily, "normal");
  doc.setFontSize(9);
  const scope = doc.splitTextToSize(
    "This SWMS is for asbestos consultancy, asbestos assessment and occupational hygiene. It does not cover asbestos removal.",
    pageWidth - MARGIN.left - MARGIN.right
  );
  doc.setTextColor(...GREY.muted);
  doc.text(scope, MARGIN.left, y);
  y += scope.length * 4 + 3;

  runTable({
    body: [
      [
        `Project ID\n${project?.projectID || "—"}`,
        `Business Details\n${COMPANY.name}\nABN: ${COMPANY.abn}\n${COMPANY.address}\n${COMPANY.phone}\n${COMPANY.email}`,
      ],
      [
        `Site Name\n${project?.name || "—"}\n\nProject Address\n${project?.address || "—"}`,
        `Principal Contractor\n${project?.projectContact?.name || clientName(project) || "—"}\n\nConsultant\n${preparedBy}`,
      ],
    ],
  });

  runTable({
    head: [["Applicable standards and codes of practice", "Relevant licences, qualifications and training"]],
    body: [[bulletList(STANDARDS), bulletList(licences)]],
  });

  runTable({
    head: [["PPE", "Plant / equipment / tools"]],
    body: [[
      bulletList(swms?.ppe),
      swms?.equipment || "—",
    ]],
  });

  runTable({
    body: [[
      `Prepared by: ${preparedBy}`,
      `Finalised: ${swms?.status === "finalised" ? issueDate : "—"}`,
    ]],
  });

  heading("High-risk construction work activities");
  doc.setFont(fontFamily, "normal");
  doc.setFontSize(9);
  doc.setTextColor(...GREY.muted);
  doc.text("Highlighted activities are included in this SWMS.", MARGIN.left, y);
  y += 5;

  const activityRows = [];
  for (let index = 0; index < HIGH_RISK_ACTIVITIES.length; index += 3) {
    activityRows.push([
      HIGH_RISK_ACTIVITIES[index] || "",
      HIGH_RISK_ACTIVITIES[index + 1] || "",
      HIGH_RISK_ACTIVITIES[index + 2] || "",
    ]);
  }
  runTable({
    body: activityRows,
    styles: { fontSize: 8, minCellHeight: 14, valign: "middle" },
    didParseCell: (data) => {
      const text = String(data.cell.raw || "");
      if (!text) return;
      if (selectedActivities.has(text)) {
        data.cell.styles.fillColor = GREY.selected;
        data.cell.styles.textColor = 255;
        data.cell.styles.fontStyle = "bold";
      }
    },
  });

  const itemHead = [[
    "#",
    "Specific work procedures",
    "Hazard",
    "Risk before controls",
    "Control",
    "Risk after controls",
    "Responsibility",
  ]];

  const colourRiskCells = (data) => {
    if (data.section !== "body") return;
    if (data.column.index !== 3 && data.column.index !== 5) return;
    const text = String(data.cell.raw || "");
    const rating = Object.keys(RATING_RGB).find((name) => text.startsWith(name));
    if (!rating) return;
    data.cell.styles.fillColor = RATING_RGB[rating].fill;
    data.cell.styles.textColor = RATING_RGB[rating].text;
    data.cell.styles.fontStyle = "bold";
  };

  const buildItemRows = (items) => {
    const rows = [];
    let lastGroup = null;
    items.forEach((item, index) => {
      const group = categoryNameById.get(String(item.categoryId || "")) || "";
      if (group !== lastGroup) {
        lastGroup = group;
        if (group) {
          rows.push([{
            content: group,
            colSpan: 7,
            styles: { fillColor: GREY.group, fontStyle: "bold", textColor: GREY.heading },
          }]);
        }
      }
      rows.push([
        String(index + 1),
        item.procedure || "—",
        item.hazard || "—",
        riskLabel(item.riskBefore),
        item.control || "—",
        riskLabel(item.riskAfter),
        item.responsibility || "—",
      ]);
    });
    return rows;
  };

  const drawItemTable = (title, items) => {
    ensure(24);
    heading(title);
    if (!items?.length) {
      doc.setFont(fontFamily, "normal");
      doc.setFontSize(9);
      doc.setTextColor(...GREY.muted);
      doc.text("None recorded.", MARGIN.left, y);
      y += 6;
      return;
    }
    runTable({
      head: itemHead,
      body: buildItemRows(items),
      styles: { fontSize: 8, valign: "top" },
      columnStyles: {
        0: { cellWidth: 12 },
        1: { cellWidth: 58 },
        2: { cellWidth: 40 },
        3: { cellWidth: 30 },
        4: { cellWidth: 62 },
        5: { cellWidth: 30 },
        6: { cellWidth: 37 },
      },
      didParseCell: colourRiskCells,
    });
  };

  drawItemTable("SWMS items", swms?.items || []);

  heading("SWMS risk matrix");
  doc.setFont(fontFamily, "normal");
  doc.setFontSize(9);
  doc.setTextColor(...GREY.muted);
  doc.text("Severity is the row. Probability is the column. A lower score is a higher risk.", MARGIN.left, y);
  y += 4;

  const matrixBody = SEVERITY_OPTIONS.map((severity) => ([
    `${severity.value} - ${severity.label}`,
    ...PROBABILITY_OPTIONS.map((probability) => String(RISK_MATRIX_SCORES[severity.value][probability.value])),
  ]));
  runTable({
    head: [[
      "Severity \\ Probability",
      ...PROBABILITY_OPTIONS.map((probability) => `${probability.value} - ${probability.label}`),
    ]],
    body: matrixBody,
    styles: { fontSize: 8, halign: "center", valign: "middle", minCellHeight: 8 },
    columnStyles: { 0: { halign: "left", cellWidth: 42 } },
    didParseCell: (data) => {
      if (data.section !== "body" || data.column.index === 0) return;
      const score = Number(data.cell.raw);
      const colours = RATING_RGB[ratingForScore(score)];
      if (!colours) return;
      data.cell.styles.fillColor = colours.fill;
      data.cell.styles.textColor = colours.text;
      data.cell.styles.fontStyle = "bold";
    },
  });

  heading("Hazard control options");
  runTable({
    head: [["Control type", "Description"]],
    body: CONTROL_HIERARCHY,
    columnStyles: { 0: { cellWidth: 40, fontStyle: "bold" } },
  });

  drawItemTable("Site specific risks", swms?.siteItems || []);

  ensure(40);
  heading("SWMS sign-off");
  const signatureRows = (swms?.signatures || []).map((entry) => {
    const name = [entry.firstName, entry.lastName].filter(Boolean).join(" ") || "Signed in the app";
    return [name, "Signed in the app", formatDate(entry.signedAt)];
  });
  if (signatureRows.length < 4) {
    while (signatureRows.length < 4) signatureRows.push(["", "", ""]);
  }
  runTable({
    head: [["Name", "Signature", "Date"]],
    body: signatureRows,
    styles: { minCellHeight: 12 },
    columnStyles: { 2: { cellWidth: 32 } },
  });

  const total = doc.getNumberOfPages();
  for (let page = 1; page <= total; page += 1) {
    doc.setPage(page);
    const pageHeight = doc.internal.pageSize.getHeight();
    paintHeader();
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GREY.muted);
    doc.text(`Prepared by: ${preparedBy}`, MARGIN.left, pageHeight - 8);
    doc.text(COMPANY.shortName, pageWidth / 2, pageHeight - 8, { align: "center" });
    doc.text(`Page ${page} of ${total}`, pageWidth - MARGIN.right, pageHeight - 8, { align: "right" });
  }

  const fileId = String(project?.projectID || "project").replace(/[^\w.-]+/g, "-");
  doc.save(`SWMS-${fileId}.pdf`);
};

export default downloadSwmsPdf;
