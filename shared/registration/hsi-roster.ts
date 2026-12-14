import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * Fills HSI's own Student Upload Form workbook for a class. Only the cells
 * for each student's row change; HSI's header rows, hidden columns, class
 * type list, formulas and logo stay exactly as HSI shipped them.
 */

export type HsiStudent = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
};

export type HsiClass = {
  classType: string;
  /** mm/dd/yyyy, as the template's header asks. */
  classDate: string;
  siteName: string;
  instructor: string;
  location: string;
};

export type HsiTemplate = {
  classTypes: string[];
  capacity: number;
};

/** The class type for HSI First Aid | CPR AED (all ages), when the list has it. */
export const HSI_DEFAULT_CLASS_TYPE = "ASHI - Adult/Infant/Child FA/CPR/AED";

const HEADER_ROW = 9;
const FIRST_DATA_ROW = HEADER_ROW + 1;
const SHEET_NAME = "Sheet1";

const COLUMNS = {
  siteName: "site name",
  classType: "class type",
  lastName: "student last name",
  firstName: "student first name",
  classDate: "class date",
  email: "student email",
  instructor: "instructor",
  location: "location",
} as const;
type ColumnKey = keyof typeof COLUMNS;
const REQUIRED: ColumnKey[] = ["lastName", "firstName", "email"];

const US_DATE = /^(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])\/\d{4}$/u;
const SHARED_STRING = /<si>([\s\S]*?)<\/si>/gu;
const TEXT_RUN = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gu;
const CELL = /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gu;
const CELL_VALUE = /<v>([\s\S]*?)<\/v>/u;
const STYLE = /\ss="(\d+)"/u;
const TYPE = /\st="([^"]+)"/u;
const LIST_VALIDATION =
  /<dataValidation\b[^>]*\btype="list"[^>]*\bsqref="([^"]+)"[^>]*>[\s\S]*?<formula1>([\s\S]*?)<\/formula1>/gu;
const RANGE = /^\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/u;
const SST_COUNTS = /<sst\b([^>]*)>/u;
const COUNT_ATTR = /\bcount="\d+"/u;
const COUNT_VALUE = /\bcount="(\d+)"/u;
const UNIQUE_COUNT_ATTR = /\buniqueCount="\d+"/u;
const SST_END = "</sst>";
const WHITESPACE = /\s+/gu;
const ENTITY = /&(amp|lt|gt|quot|apos);/gu;
const SHEET_ENTRY = /<sheet\b[^>]*\bname="([^"]*)"[^>]*\br:id="([^"]+)"/gu;
const RELATIONSHIP =
  /<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/gu;
const RELATIONSHIP_REVERSED =
  /<Relationship\b[^>]*\bTarget="([^"]+)"[^>]*\bId="([^"]+)"/gu;
const SHEET_DATA_END = "</sheetData>";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decode(value: string) {
  return value.replace(ENTITY, (_, name: string) => ENTITIES[name] ?? "");
}

/** Drops characters XML 1.0 can't hold, keeping tabs and line breaks. */
function xmlCharacters(value: string) {
  return [...value]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 || code === 9 || code === 10 || code === 13;
    })
    .join("");
}

function escapeXml(value: string) {
  return xmlCharacters(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function normalize(value: string) {
  return value.trim().toLowerCase().replace(WHITESPACE, " ");
}

function columnNumber(letters: string) {
  let total = 0;
  for (const letter of letters) {
    total = total * 26 + (letter.charCodeAt(0) - 64);
  }
  return total;
}

type Workbook = {
  files: Record<string, Uint8Array>;
  sheetPath: string;
  sheet: string;
  strings: string[];
  sst: string;
};

function sheetPath(files: Record<string, Uint8Array>) {
  const workbook = files["xl/workbook.xml"];
  const rels = files["xl/_rels/workbook.xml.rels"];
  if (!(workbook && rels)) {
    throw new Error("This file isn’t an Excel workbook (.xlsx).");
  }
  const sheets = [...strFromU8(workbook).matchAll(SHEET_ENTRY)];
  const sheet =
    sheets.find(([, name]) => decode(name ?? "") === SHEET_NAME) ??
    sheets.at(0);
  const relsXml = strFromU8(rels);
  const targets = new Map<string, string>([
    ...[...relsXml.matchAll(RELATIONSHIP)].map(
      ([, id, path]) => [id ?? "", path ?? ""] as [string, string]
    ),
    ...[...relsXml.matchAll(RELATIONSHIP_REVERSED)].map(
      ([, path, id]) => [id ?? "", path ?? ""] as [string, string]
    ),
  ]);
  const found = sheet ? targets.get(sheet[2] ?? "") : undefined;
  if (!found) {
    throw new Error("The workbook has no worksheet to fill.");
  }
  return found.startsWith("/") ? found.slice(1) : `xl/${found}`;
}

function open(bytes: Uint8Array): Workbook {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch (error) {
    throw new Error("This file isn’t an Excel workbook (.xlsx).", {
      cause: error,
    });
  }
  const path = sheetPath(files);
  const sheet = files[path];
  if (!sheet) {
    throw new Error("The workbook has no worksheet to fill.");
  }
  const shared = files["xl/sharedStrings.xml"];
  if (!shared) {
    throw new Error("This doesn’t look like HSI’s Student Upload Form.");
  }
  const sst = strFromU8(shared);
  const strings = [...sst.matchAll(SHARED_STRING)].map(([, item]) =>
    decode(
      [...(item ?? "").matchAll(TEXT_RUN)].map(([, text]) => text).join("")
    )
  );
  return { files, sheetPath: path, sheet: strFromU8(sheet), strings, sst };
}

type Cell = {
  column: string;
  row: number;
  attributes: string;
  inner: string | undefined;
  raw: string;
};

function cells(xml: string): Cell[] {
  return [...xml.matchAll(CELL)].map((match) => ({
    column: match[1] ?? "",
    row: Number(match[2]),
    attributes: match[3] ?? "",
    inner: match[4],
    raw: match[0],
  }));
}

function cellText(cell: Cell, strings: string[]) {
  const value = cell.inner?.match(CELL_VALUE)?.[1];
  if (value === undefined) {
    return "";
  }
  return cell.attributes.match(TYPE)?.[1] === "s"
    ? (strings[Number(value)] ?? "")
    : decode(value);
}

function headerColumns(book: Workbook) {
  const headers = cells(book.sheet).filter((cell) => cell.row === HEADER_ROW);
  const found = new Map<ColumnKey, string>();
  for (const [key, label] of Object.entries(COLUMNS) as [ColumnKey, string][]) {
    const cell = headers.find((header) =>
      normalize(cellText(header, book.strings)).startsWith(label)
    );
    if (cell) {
      found.set(key, cell.column);
    }
  }
  const missing = REQUIRED.filter((key) => !found.has(key));
  if (missing.length) {
    throw new Error(
      `This doesn’t look like HSI’s Student Upload Form: row ${HEADER_ROW} has no ${missing.map((key) => `“${COLUMNS[key]}”`).join(", ")} column.`
    );
  }
  return found;
}

/** The class type choices and the data rows from the template's own dropdown. */
function classTypeList(
  book: Workbook,
  column: string | undefined
): { classTypes: string[]; lastRow: number | undefined } {
  if (!column) {
    return { classTypes: [], lastRow: undefined };
  }
  for (const [, sqref, formula] of book.sheet.matchAll(LIST_VALIDATION)) {
    const target = (sqref ?? "").split(" ").find((ref) => {
      const range = ref.match(RANGE);
      return range?.[1] === column;
    });
    const source = decode(formula ?? "").match(RANGE);
    if (target && source && source[1] === source[3]) {
      const lastRow = Number(target.match(RANGE)?.[4]);
      const from = Number(source[2]);
      const to = Number(source[4]);
      const values = cells(book.sheet)
        .filter(
          (cell) =>
            cell.column === source[1] && cell.row >= from && cell.row <= to
        )
        .map((cell) => cellText(cell, book.strings))
        .filter((value) => value.trim());
      return { classTypes: values, lastRow };
    }
  }
  return { classTypes: [], lastRow: undefined };
}

function layout(book: Workbook) {
  const columns = headerColumns(book);
  const { classTypes, lastRow } = classTypeList(book, columns.get("classType"));
  const rows = cells(book.sheet).filter((cell) => cell.row >= FIRST_DATA_ROW);
  const last = lastRow ?? Math.max(FIRST_DATA_ROW, ...rows.map((c) => c.row));
  return { columns, classTypes, capacity: last - FIRST_DATA_ROW + 1 };
}

/** Checks an uploaded file is HSI's form and reads its class type choices. */
export function readHsiTemplate(bytes: Uint8Array): HsiTemplate {
  const { classTypes, capacity } = layout(open(bytes));
  return { classTypes, capacity };
}

/** The class type to preselect: the all-ages first aid, CPR and AED option. */
export function defaultHsiClassType(classTypes: string[]) {
  return classTypes.includes(HSI_DEFAULT_CLASS_TYPE)
    ? HSI_DEFAULT_CLASS_TYPE
    : "";
}

/** A day in the session's time zone, as HSI's mm/dd/yyyy. */
export function hsiClassDate(timestamp: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(timestamp);
  const part = (type: string) =>
    parts.find((value) => value.type === type)?.value ?? "";
  return `${part("month")}/${part("day")}/${part("year")}`;
}

class SharedStrings {
  readonly #book: Workbook;
  readonly #index = new Map<string, number>();
  readonly #added: string[] = [];
  #references = 0;

  constructor(book: Workbook) {
    this.#book = book;
    for (const [index, value] of book.strings.entries()) {
      if (!this.#index.has(value)) {
        this.#index.set(value, index);
      }
    }
  }

  id(value: string) {
    this.#references += 1;
    const existing = this.#index.get(value);
    if (existing !== undefined) {
      return existing;
    }
    const next = this.#book.strings.length + this.#added.length;
    this.#added.push(value);
    this.#index.set(value, next);
    return next;
  }

  xml() {
    const base = this.#book.sst;
    const unique = this.#book.strings.length + this.#added.length;
    const opening = base.match(SST_COUNTS)?.[1] ?? "";
    const count = Number(opening.match(COUNT_VALUE)?.[1] ?? 0);
    const attributes = (
      COUNT_ATTR.test(opening) ? opening : `${opening} count="0"`
    ).replace(COUNT_ATTR, `count="${count + this.#references}"`);
    const withUnique = UNIQUE_COUNT_ATTR.test(attributes)
      ? attributes.replace(UNIQUE_COUNT_ATTR, `uniqueCount="${unique}"`)
      : `${attributes} uniqueCount="${unique}"`;
    const items = this.#added
      .map(
        (value) => `<si><t xml:space="preserve">${escapeXml(value)}</t></si>`
      )
      .join("");
    return base
      .replace(SST_COUNTS, `<sst${withUnique}>`)
      .replace(SST_END, `${items}${SST_END}`);
  }
}

function setRow(
  sheet: string,
  row: number,
  values: Map<string, number>
): string {
  const start = sheet.indexOf(`<row r="${row}"`);
  if (start === -1) {
    const added = [...values.entries()]
      .sort(([a], [b]) => columnNumber(a) - columnNumber(b))
      .map(([column, id]) => `<c r="${column}${row}" t="s"><v>${id}</v></c>`)
      .join("");
    return sheet.replace(
      SHEET_DATA_END,
      `<row r="${row}">${added}</row>${SHEET_DATA_END}`
    );
  }
  const openEnd = sheet.indexOf(">", start);
  const selfClosing = sheet[openEnd - 1] === "/";
  const close = selfClosing ? openEnd + 1 : sheet.indexOf("</row>", openEnd);
  const opening = selfClosing
    ? `${sheet.slice(start, openEnd - 1)}>`
    : sheet.slice(start, openEnd + 1);
  const body = selfClosing ? "" : sheet.slice(openEnd + 1, close);
  const existing = cells(body);
  const written = new Set<string>();
  const updated = existing.map((cell) => {
    const id = values.get(cell.column);
    if (id === undefined) {
      return { column: cell.column, xml: cell.raw };
    }
    written.add(cell.column);
    const style = cell.attributes.match(STYLE)?.[1];
    return {
      column: cell.column,
      xml: `<c r="${cell.column}${row}"${style ? ` s="${style}"` : ""} t="s"><v>${id}</v></c>`,
    };
  });
  for (const [column, id] of values) {
    if (!written.has(column)) {
      updated.push({
        column,
        xml: `<c r="${column}${row}" t="s"><v>${id}</v></c>`,
      });
    }
  }
  const rebuilt = updated
    .sort((a, b) => columnNumber(a.column) - columnNumber(b.column))
    .map((cell) => cell.xml)
    .join("");
  const end = selfClosing ? close : close + "</row>".length;
  return `${sheet.slice(0, start)}${opening}${rebuilt}</row>${sheet.slice(end)}`;
}

function checkExport(
  students: HsiStudent[],
  details: HsiClass,
  classTypes: string[],
  capacity: number
) {
  if (!students.length) {
    throw new Error("There are no students to export.");
  }
  if (students.length > capacity) {
    throw new Error(
      `HSI’s form holds ${capacity} students; this class has ${students.length}.`
    );
  }
  if (details.classDate && !US_DATE.test(details.classDate)) {
    throw new Error("Enter the class date as mm/dd/yyyy.");
  }
  if (
    details.classType &&
    classTypes.length &&
    !classTypes.includes(details.classType)
  ) {
    throw new Error("Choose a class type from HSI’s list.");
  }
  for (const student of students) {
    if (!(student.firstName.trim() && student.lastName.trim())) {
      throw new Error("Every student needs a first and last name.");
    }
  }
}

/**
 * Writes one student per row from row 10, in HSI's template. Blank class
 * fields leave the template's cells untouched.
 */
export function fillHsiTemplate(
  bytes: Uint8Array,
  students: HsiStudent[],
  details: HsiClass
): Uint8Array {
  const book = open(bytes);
  const { columns, classTypes, capacity } = layout(book);
  checkExport(students, details, classTypes, capacity);
  const strings = new SharedStrings(book);
  let { sheet } = book;
  for (const [index, student] of students.entries()) {
    const fields: Partial<Record<ColumnKey, string>> = {
      siteName: details.siteName,
      classType: details.classType,
      lastName: student.lastName,
      firstName: student.firstName,
      classDate: details.classDate,
      email: student.email,
      instructor: details.instructor,
      location: details.location,
    };
    const values = new Map<string, number>();
    for (const [key, value] of Object.entries(fields) as [
      ColumnKey,
      string,
    ][]) {
      const column = columns.get(key);
      if (column && value.trim()) {
        values.set(
          column,
          strings.id(key === "classType" ? value : value.trim())
        );
      }
    }
    sheet = setRow(sheet, FIRST_DATA_ROW + index, values);
  }
  const files = {
    ...book.files,
    [book.sheetPath]: strToU8(sheet),
    "xl/sharedStrings.xml": strToU8(strings.xml()),
  };
  return zipSync(files, { level: 6 });
}
