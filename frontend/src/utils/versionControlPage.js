import { reportRevisionService } from "../services/api";
import { formatDateInSydney } from "./dateUtils";

const AWAITING_AUTHORISATION = "Awaiting authorisation";

function sameInstant(left, right) {
  const a = new Date(left).getTime();
  const b = new Date(right).getTime();
  return Number.isFinite(a) && a === b;
}

/**
 * Fibre ID and Fibre Count keep one stored issue date. A later revision was
 * inheriting that original timestamp. When this version was opened later,
 * use that later date instead of repeating the previous version.
 */
function issueDateForCurrentRevision({
  reportType,
  revision,
  issueDate,
  approvedBy,
  previousIssuedAt,
  revisedAt,
}) {
  const tracksEachVersion =
    reportType === "fibre_id" || reportType === "fibre_count";
  if (!tracksEachVersion || !approvedBy || revision < 1) return issueDate || null;
  if (!previousIssuedAt || !revisedAt) return issueDate || null;
  const openedAt = new Date(revisedAt).getTime();
  const previousAt = new Date(previousIssuedAt).getTime();
  if (!Number.isFinite(openedAt) || !(openedAt > previousAt)) return issueDate || null;
  if (!issueDate || sameInstant(issueDate, previousIssuedAt)) return revisedAt;
  return issueDate;
}

function reportIdString(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (value._id) return String(value._id);
  return String(value);
}

function headerCell(text, extra = {}) {
  return {
    text,
    style: "tableHeader",
    fontSize: 7,
    fillColor: "#f0f0f0",
    ...extra,
  };
}

function bodyCell(text, extra = {}) {
  const value = text == null || text === "" ? "—" : String(text);
  return {
    text: value,
    style: "tableContent",
    fontSize: 7,
    ...extra,
  };
}

/**
 * Rows for the version control table.
 * Each superseded version keeps the issue date and approver stored when it was replaced.
 * The current row shows the live issue date and approver only while that version is authorised.
 */
export async function loadVersionControlRows({
  reportType,
  reportId,
  reportKey,
  revision = 0,
  approvedBy,
  issueDate,
}) {
  const current = Math.max(0, Number(revision) || 0);
  const approver = String(approvedBy || "").trim();
  const id = reportIdString(reportId);
  let entries = [];

  if (reportType && id) {
    try {
      const response = await reportRevisionService.list({
        reportType,
        reportId: id,
        reportKey: reportKey || reportType,
      });
      entries = response.data?.entries || [];
    } catch (error) {
      console.warn("Version control history could not be loaded:", error);
    }
  }

  const byNumber = new Map(
    entries.map((entry) => [Number(entry.revisionNumber), entry]),
  );
  const issuedAtBySuperseded = new Map();
  const approvedByBySuperseded = new Map();
  entries.forEach((entry) => {
    const superseded = Number(entry.supersededRevision);
    if (!Number.isFinite(superseded)) return;
    if (entry.issuedAt) issuedAtBySuperseded.set(superseded, entry.issuedAt);
    const storedApprover = String(entry.approvedBy || "").trim();
    if (storedApprover) approvedByBySuperseded.set(superseded, storedApprover);
  });
  const currentEntry = byNumber.get(current);
  const resolvedIssueDate = issueDateForCurrentRevision({
    reportType,
    revision: current,
    issueDate,
    approvedBy: approver,
    previousIssuedAt: issuedAtBySuperseded.get(current - 1),
    revisedAt: currentEntry?.revisedAt,
  });
  const rows = [];

  for (let number = 0; number <= current; number += 1) {
    const entry = byNumber.get(number);
    const isCurrent = number === current;
    const dateValue = isCurrent
      ? approver
        ? resolvedIssueDate
        : null
      : issuedAtBySuperseded.get(number);
    rows.push({
      number,
      reason: number === 0 ? "Original issue" : entry?.reason || "—",
      approvedBy: isCurrent
        ? approver || AWAITING_AUTHORISATION
        : approvedByBySuperseded.get(number) || "—",
      date: formatDateInSydney(dateValue) || "—",
      rawDate: dateValue || null,
    });
  }

  return rows;
}

/** pdfMake block: its own page, heading, and the version control table. */
export function buildVersionControlContent(rows, { pageBreak = true } = {}) {
  return {
    ...(pageBreak ? { pageBreak: "before" } : {}),
    stack: [
      {
        text: "VERSION CONTROL",
        style: "header",
        alignment: "center",
        margin: [0, 0, 0, 12],
      },
      {
        table: {
          headerRows: 1,
          widths: [36, "*", "26%", "16%"],
          body: [
            [
              headerCell("Rev", { alignment: "center" }),
              headerCell("Reason for revision"),
              headerCell("Version approved by"),
              headerCell("Date"),
            ],
            ...rows.map((row) => [
              bodyCell(row.number, { alignment: "center" }),
              bodyCell(row.reason),
              bodyCell(row.approvedBy),
              bodyCell(row.date),
            ]),
          ],
        },
        layout: {
          hLineWidth: (i, node) =>
            i === 0 || i === 1 || i === node.table.body.length ? 1 : 0.5,
          vLineWidth: (i, node) =>
            i === 0 || i === node.table.widths.length ? 1 : 0.5,
          hLineColor: () => "gray",
          vLineColor: () => "gray",
          paddingLeft: () => 4,
          paddingRight: () => 4,
          paddingTop: () => 6,
          paddingBottom: () => 6,
          fillColor: (rowIndex) => (rowIndex === 0 ? "#f0f0f0" : null),
        },
      },
    ],
  };
}
