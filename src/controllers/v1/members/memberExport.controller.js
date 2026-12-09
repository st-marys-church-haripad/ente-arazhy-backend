const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Member = require('../../../models/member.model');

const CHURCH_NAME = "St. Mary's Orthodox Church, Haripad";
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const FONT_DIR = path.join(__dirname, '../../../assets/fonts');

/* ========== Helpers ========== */

const fileDate = () => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
const printDate = () =>
  new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata'
  }).format(new Date());

const toList = (value) =>
  [].concat(value ?? [])
    .flatMap((item) => String(item).split(','))
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);

const cleanText = (value) =>
  typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';

/* Finds the family heads and their family address */
const loadRows = async (query) => {
  const filter = { isFamilyHead: true };
  if (query.includeInactive !== 'true') filter.isActive = true;

  if (query.churchId) {
    if (!mongoose.isValidObjectId(String(query.churchId))) {
      return { error: 'churchId is not valid' };
    }
    filter.churchId = String(query.churchId);
  }

  const divisionIds = toList(query.divisionId);
  if (divisionIds.length > 0) {
    if (!divisionIds.every((id) => mongoose.isValidObjectId(id))) {
      return { error: 'divisionId must contain valid division IDs' };
    }
    filter.divisionId = divisionIds.length === 1 ? divisionIds[0] : { $in: divisionIds };
  }

  const heads = await Member.find(filter)
    .select('houseNumber fullName firstName lastName familyId')
    .populate('familyId', 'address')
    .lean();

  const rows = heads
    .map((head) => ({
      houseNumber: head.houseNumber ?? null,
      name: head.fullName || [head.firstName, head.lastName].filter(Boolean).join(' '),
      address: cleanText(head.familyId?.address)
    }))
    .sort(
      (a, b) =>
        (a.houseNumber ?? Infinity) - (b.houseNumber ?? Infinity) || a.name.localeCompare(b.name)
    );

  return { rows };
};

/* ========== Excel ========== */

const HAS_MALAYALAM = /[\u0D00-\u0D7F]/;

/* Rough number of lines a cell will need, to set the row height */
const estimateLines = (text, charsPerLine) =>
  text
    .split('\n')
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);

const sendExcel = async (res, rows, filename) => {
  const ExcelJS = require('exceljs'); // loaded only when needed

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Ente Arazhy';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Family Heads', {
    views: [{ state: 'frozen', ySplit: 3 }]
  });

  sheet.columns = [
    { key: 'sl', width: 8 },
    { key: 'houseNumber', width: 14 },
    { key: 'nameAddress', width: 70 }
  ];

  sheet.mergeCells('A1:C1');
  sheet.getCell('A1').value = `${CHURCH_NAME} - Family Heads`;
  sheet.getCell('A1').font = { bold: true, size: 14 };

  sheet.mergeCells('A2:C2');
  sheet.getCell('A2').value = `Generated on ${printDate()}   |   Total: ${rows.length}`;
  sheet.getCell('A2').font = { italic: true, color: { argb: 'FF666666' } };

  const header = sheet.getRow(3);
  header.values = ['Sl No', 'House Number', 'Name & Address'];
  header.height = 22;
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5DA83D' } };
    cell.alignment = { vertical: 'middle' };
  });

  rows.forEach((row, index) => {
    const richText = [{ text: row.name, font: { name: 'Calibri', size: 11, bold: true } }];
    if (row.address) {
      richText.push({
        text: `\n${row.address}`,
        font: { name: 'Calibri', size: 10, color: { argb: 'FF444444' } }
      });
    }

    const added = sheet.addRow({
      sl: index + 1,
      houseNumber: row.houseNumber,
      nameAddress: { richText }
    });

    const charsPerLine = HAS_MALAYALAM.test(`${row.name}${row.address}`) ? 50 : 70;
    const lines = estimateLines(row.name, charsPerLine) + (row.address ? estimateLines(row.address, charsPerLine) : 0);
    added.height = Math.max(20, lines * 15 + 4);

    added.alignment = { vertical: 'top', wrapText: true };
    added.getCell('sl').alignment = { vertical: 'top', horizontal: 'center' };
    added.getCell('houseNumber').alignment = { vertical: 'top', horizontal: 'left' };
    added.eachCell((cell) => {
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFE2E8DF' } } };
    });
  });

  sheet.autoFilter = { from: 'A3', to: `C${3 + rows.length}` };
  sheet.pageSetup = {
    paperSize: 9, // A4
    orientation: 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    printTitlesRow: '3:3'
  };

  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await workbook.xlsx.write(res);
  res.end();
};

/* ========== PDF ========== */

const MALAYALAM_CHAR = /[\u0D00-\u0D7F\u200C\u200D]/; // includes the joiners used inside Malayalam words
const NEUTRAL_CHAR = /[\s.,;:!?'"()\-/&#]/;

/* Splits text into Malayalam and non-Malayalam pieces so each gets the right font */
const splitRuns = (text) => {
  const runs = [];
  for (const char of text) {
    const isMalayalam = MALAYALAM_CHAR.test(char);
    const neutral = !isMalayalam && NEUTRAL_CHAR.test(char);
    const last = runs[runs.length - 1];

    if (last && (neutral || last.ml === isMalayalam)) last.text += char;
    else runs.push({ text: char, ml: isMalayalam });
  }
  return runs;
};

/* Name (bold) on the first line, address below */
const cellRuns = (row) => {
  const runs = splitRuns(row.name || '-').map((run) => ({ ...run, bold: true }));
  if (row.address) {
    runs.push(
      { text: '\n', ml: false, bold: true },
      ...splitRuns(row.address).map((run) => ({ ...run, bold: false }))
    );
  }
  return runs;
};

const malayalamFonts = () => {
  const regular = path.join(FONT_DIR, 'NotoSansMalayalam-Regular.ttf');
  const bold = path.join(FONT_DIR, 'NotoSansMalayalam-Bold.ttf');

  if (!fs.existsSync(regular)) {
    console.warn(`Malayalam font not found at ${regular}. Malayalam text will not show in the PDF.`);
    return null;
  }
  return { regular, bold: fs.existsSync(bold) ? bold : regular };
};

const sendPdf = (res, rows, filename) =>
  new Promise((resolve, reject) => {
    const PDFDocument = require('pdfkit'); // loaded only when needed
    const fonts = malayalamFonts();

    const LEFT = 40;
    const PAD = 5;
    const COLUMNS = [
      { label: 'Sl No', width: 40 },
      { label: 'House No', width: 65 },
      { label: 'Name & Address', width: 410 }
    ];
    const TABLE_WIDTH = COLUMNS.reduce((sum, column) => sum + column.width, 0); // 515
    const CELL_WIDTH = COLUMNS[2].width - PAD * 2;

    const createDoc = (options) => {
      const doc = new PDFDocument(options);
      if (fonts) {
        doc.registerFont('ML', fonts.regular);
        doc.registerFont('ML-Bold', fonts.bold);
      }
      return doc;
    };

    const pickFont = (run) => {
      if (run.ml && fonts) return run.bold ? 'ML-Bold' : 'ML';
      return run.bold ? 'Helvetica-Bold' : 'Helvetica';
    };

    /* Draws the runs one after another so each piece uses its own font */
    const drawCell = (doc, runs, x, y) => {
      runs.forEach((run, index) => {
        doc.font(pickFont(run)).fontSize(run.bold ? 10 : 9);
        const last = index === runs.length - 1;
        if (index === 0) doc.text(run.text, x, y, { width: CELL_WIDTH, continued: !last });
        else doc.text(run.text, { width: CELL_WIDTH, continued: !last });
      });
    };

    /* A tall scratch page is used to measure how high each row will be */
    const scratch = createDoc({ size: [600, 40000], margin: 0 });
    const measure = (runs) => {
      scratch.x = 0;
      scratch.y = 0;
      drawCell(scratch, runs, 0, 0);
      return scratch.y;
    };

    const doc = createDoc({
      size: 'A4',
      margin: 40,
      bufferPages: true,
      info: { Title: `${CHURCH_NAME} - Family Heads`, Author: 'Ente Arazhy' }
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    doc.on('error', reject);
    res.on('close', resolve);
    doc.pipe(res);

    const drawHeader = (y) => {
      doc.rect(LEFT, y, TABLE_WIDTH, 22).fill('#5DA83D');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10);
      let x = LEFT;
      COLUMNS.forEach((column) => {
        doc.text(column.label, x + PAD, y + 6, { width: column.width - PAD * 2, lineBreak: false });
        x += column.width;
      });
      doc.fillColor('#253244');
      return y + 22;
    };

    /* Title */
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#253244')
      .text(`${CHURCH_NAME} - Family Heads`, LEFT, 40);
    doc.font('Helvetica').fontSize(9).fillColor('#647084')
      .text(`Generated on ${printDate()}   |   Total: ${rows.length}`, LEFT, 60);

    let y = drawHeader(85);

    rows.forEach((row, index) => {
      const runs = cellRuns(row);
      const rowHeight = Math.max(measure(runs), 12) + 10;

      if (y + rowHeight > doc.page.height - 50) {
        doc.addPage();
        y = drawHeader(40);
      }

      doc.fillColor('#253244').font('Helvetica').fontSize(10);
      doc.text(String(index + 1), LEFT + PAD, y + 5, { width: COLUMNS[0].width - PAD * 2, lineBreak: false });
      doc.text(
        row.houseNumber == null ? '' : String(row.houseNumber),
        LEFT + COLUMNS[0].width + PAD,
        y + 5,
        { width: COLUMNS[1].width - PAD * 2, lineBreak: false }
      );

      doc.fillColor('#253244');
      drawCell(doc, runs, LEFT + COLUMNS[0].width + COLUMNS[1].width + PAD, y + 5);

      doc.moveTo(LEFT, y + rowHeight).lineTo(LEFT + TABLE_WIDTH, y + rowHeight)
        .lineWidth(0.5).strokeColor('#E2E8DF').stroke();
      y += rowHeight;
    });

    /* Page numbers */
    const pages = doc.bufferedPageRange();
    for (let i = 0; i < pages.count; i += 1) {
      doc.switchToPage(pages.start + i);
      doc.page.margins.bottom = 0; // otherwise writing near the bottom adds a blank page
      doc.font('Helvetica').fontSize(8).fillColor('#647084')
        .text(`Page ${i + 1} of ${pages.count}`, LEFT, doc.page.height - 30, {
          width: TABLE_WIDTH,
          align: 'center'
        });
    }

    doc.end();
  });

/**
 * Download the family heads list (admin/vicar)
 * GET /export/family-heads
 * Query: format=xlsx|pdf (default xlsx), divisionId, churchId, includeInactive=true
 */
exports.exportFamilyHeads = async (req, res, next) => {
  try {
    const format = String(req.query.format || 'xlsx').toLowerCase();
    if (!['xlsx', 'pdf'].includes(format)) {
      return res.status(400).json({ success: false, message: 'format must be xlsx or pdf' });
    }

    const result = await loadRows(req.query);
    if (result.error) {
      return res.status(400).json({ success: false, message: result.error });
    }

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'No family heads found for the selected filters'
      });
    }

    /* Who downloaded what (no personal data in the log) */
    console.log(`Export family heads: user=${req.userId} format=${format} rows=${result.rows.length}`);

    const filename = `family-heads-${fileDate()}.${format}`;
    res.setHeader('Cache-Control', 'no-store');

    if (format === 'xlsx') {
      await sendExcel(res, result.rows, filename);
    } else {
      await sendPdf(res, result.rows, filename);
    }
  } catch (error) {
    next(error);
  }
};