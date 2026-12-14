import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { read } from "xlsx";
import {
  defaultHsiClassType,
  fillHsiTemplate,
  hsiClassDate,
  readHsiTemplate,
} from "../../shared/registration/hsi-roster";

const CLASS_TYPES = [
  "AHA - Adult CPR",
  "MFA - Adult/Infant/Child FA/CPR/AED",
  "ASHI - Adult/Infant/Child FA/CPR/AED",
  "ASHI - Adult First Aid ",
];
const HEADERS = [
  ["A", "HIDDEN MASTER KIT VALUE"],
  ["B", "Site Name"],
  ["C", "Class type from drop down list"],
  ["D", "Student Last Name"],
  ["E", "Student First Name"],
  ["F", "Class Date (mm/dd/yyyy)"],
  ["G", "Student Email"],
  ["H", "Department"],
  ["I", "Acct code"],
  ["J", "Instructor"],
  ["K", "Location"],
] as const;
const VALIDATIONS =
  '<dataValidations count="1"><dataValidation type="list" allowBlank="1" sqref="C10:C14"><formula1>$AJ$10:$AJ$13</formula1></dataValidation></dataValidations>';
const COLS =
  '<cols><col min="1" max="3" width="9" hidden="1" customWidth="1"/></cols>';

/** A small stand-in shaped like HSI's Student Upload Form. */
function template() {
  const strings = [...HEADERS.map(([, label]) => label), ...CLASS_TYPES];
  const header = HEADERS.map(
    ([column], index) => `<c r="${column}9" s="2" t="s"><v>${index}</v></c>`
  ).join("");
  const rows = [10, 11, 12, 13, 14]
    .map((row, index) => {
      const formula =
        row === 10
          ? '<f t="shared" ref="A10:A14" si="0">VLOOKUP(C10,$AJ$10:$AJ$14,2,FALSE)</f>'
          : '<f t="shared" si="0"/>';
      const listItem =
        index < CLASS_TYPES.length
          ? `<c r="AJ${row}" s="3" t="s"><v>${HEADERS.length + index}</v></c>`
          : "";
      return `<row r="${row}"><c r="A${row}" s="17" t="e">${formula}<v>#N/A</v></c><c r="C${row}" s="22"/><c r="D${row}" s="23"/><c r="E${row}" s="23"/><c r="F${row}" s="24"/><c r="G${row}" s="25"/>${listItem}</row>`;
    })
    .join("");
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${COLS}<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="9" s="1">${header}</row>${rows}</sheetData>${VALIDATIONS}</worksheet>`;
  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings
    .map((value) => `<si><t xml:space="preserve">${value}</t></si>`)
    .join("")}</sst>`;
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'
    ),
    "_rels/.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    ),
    "xl/workbook.xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'
    ),
    "xl/worksheets/sheet1.xml": strToU8(sheet),
    "xl/sharedStrings.xml": strToU8(sst),
  });
}

const STUDENTS = [
  {
    id: "s1",
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.test",
  },
  {
    id: "s2",
    firstName: "José",
    lastName: "de la Cruz & Sons <Jr>",
    email: "jose@example.test",
  },
];
const CLASS = {
  classType: "ASHI - Adult/Infant/Child FA/CPR/AED",
  classDate: "01/09/2027",
  siteName: "",
  instructor: "Evan Taylor",
  location: "Taylored Instruction",
};

describe("HSI roster export", () => {
  it("reads the class type dropdown and preselects the all-ages option", () => {
    const { classTypes, capacity } = readHsiTemplate(template());
    expect(classTypes).toEqual(CLASS_TYPES);
    expect(capacity).toBe(5);
    expect(defaultHsiClassType(classTypes)).toBe(
      "ASHI - Adult/Infant/Child FA/CPR/AED"
    );
    expect(defaultHsiClassType(["AHA - Adult CPR"])).toBe("");
  });

  it("fills one student per row from row 10 and keeps HSI's layout", () => {
    const bytes = fillHsiTemplate(template(), STUDENTS, CLASS);
    const sheet = read(bytes, { cellFormula: true }).Sheets.Sheet1;
    const value = (cell: string) => sheet?.[cell]?.v;
    expect(value("D9")).toBe("Student Last Name");
    expect([value("D10"), value("E10"), value("G10")]).toEqual([
      "Lovelace",
      "Ada",
      "ada@example.test",
    ]);
    expect([value("D11"), value("E11")]).toEqual([
      "de la Cruz & Sons <Jr>",
      "José",
    ]);
    expect(value("C10")).toBe("ASHI - Adult/Infant/Child FA/CPR/AED");
    expect(value("F11")).toBe("01/09/2027");
    expect(value("J10")).toBe("Evan Taylor");
    expect(value("K11")).toBe("Taylored Instruction");
    expect(value("B10")).toBeUndefined();
    expect(value("H10")).toBeUndefined();
    expect(value("D12")).toBeUndefined();
    expect(sheet?.A10?.f).toBe("VLOOKUP(C10,$AJ$10:$AJ$14,2,FALSE)");
    expect(sheet?.A11?.f).toBe("VLOOKUP(C11,$AJ$10:$AJ$14,2,FALSE)");

    const files = unzipSync(bytes);
    const xml = strFromU8(
      files["xl/worksheets/sheet1.xml"] ?? new Uint8Array()
    );
    expect(xml).toContain(VALIDATIONS);
    expect(xml).toContain(COLS);
    expect(xml).toContain('<c r="D10" s="23" t="s">');
    expect(xml).toContain('<f t="shared" ref="A10:A14" si="0">');
    const sst = strFromU8(files["xl/sharedStrings.xml"] ?? new Uint8Array());
    expect(sst).toContain("de la Cruz &amp; Sons &lt;Jr&gt;");
    expect(sst).toContain('uniqueCount="');
    expect(
      sst.match(/ASHI - Adult\/Infant\/Child FA\/CPR\/AED/gu)
    ).toHaveLength(1);
  });

  it("keeps a class type's exact spelling, trailing space included", () => {
    const bytes = fillHsiTemplate(template(), STUDENTS.slice(0, 1), {
      ...CLASS,
      classType: "ASHI - Adult First Aid ",
    });
    expect(read(bytes).Sheets.Sheet1?.C10?.v).toBe("ASHI - Adult First Aid ");
  });

  it("refuses bad dates, unknown class types, nameless or too many students", () => {
    expect(() =>
      fillHsiTemplate(template(), STUDENTS, {
        ...CLASS,
        classDate: "2027-01-09",
      })
    ).toThrow("mm/dd/yyyy");
    expect(() =>
      fillHsiTemplate(template(), STUDENTS, {
        ...CLASS,
        classType: "HSI - Everything",
      })
    ).toThrow("HSI’s list");
    expect(() =>
      fillHsiTemplate(
        template(),
        [{ ...STUDENTS[0], id: "x", lastName: " " }] as typeof STUDENTS,
        CLASS
      )
    ).toThrow("first and last name");
    const crowd = Array.from({ length: 6 }, (_, index) => ({
      ...STUDENTS[0],
      id: `s${index}`,
    })) as typeof STUDENTS;
    expect(() => fillHsiTemplate(template(), crowd, CLASS)).toThrow(
      "holds 5 students"
    );
    expect(() => fillHsiTemplate(template(), [], CLASS)).toThrow("no students");
  });

  it("rejects files that aren't HSI's form", () => {
    expect(() => readHsiTemplate(strToU8("not a zip"))).toThrow(
      "isn’t an Excel workbook"
    );
    const other = unzipSync(template());
    other["xl/sharedStrings.xml"] = strToU8(
      strFromU8(other["xl/sharedStrings.xml"] ?? new Uint8Array()).replace(
        "Student Email",
        "Phone"
      )
    );
    expect(() => readHsiTemplate(zipSync(other))).toThrow("student email");
  });

  it("formats the class date in the session's time zone", () => {
    expect(hsiClassDate(Date.UTC(2027, 0, 10, 2), "America/Los_Angeles")).toBe(
      "01/09/2027"
    );
  });
});
