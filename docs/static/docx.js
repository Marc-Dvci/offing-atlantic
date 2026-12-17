// Turns the evidence sheet on screen into a Word file, in the browser: headings, paragraphs, tables and the map. No dependency.
const Docx = (() => {
  const xml = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const COLOUR = { write: "B45309", dim: "556877", kicker: "556877", src: "556877" };
  const TEXT = 9638; // width of the text on A4 with margins of 2 cm, in twentieths of a point

  function runs(node, look = {}) { // the text of a node, keeping italics, bold and line breaks
    let out = "";
    for (const c of node.childNodes) {
      if (c.nodeType === 3) {
        const t = c.textContent.replace(/\s+/g, " ");
        if (t) out += `<w:r><w:rPr>${look.b ? "<w:b/>" : ""}${look.i ? "<w:i/>" : ""}${look.colour ? `<w:color w:val="${look.colour}"/>` : ""}${look.size ? `<w:sz w:val="${look.size}"/>` : ""}</w:rPr><w:t xml:space="preserve">${xml(t)}</w:t></w:r>`;
      } else if (c.nodeName === "BR") out += "<w:r><w:br/></w:r>";
      else if (c.nodeType === 1) out += runs(c, { ...look, i: look.i || c.nodeName === "I", b: look.b || c.nodeName === "B" });
    }
    return out;
  }
  const para = (node, style, look, extra = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr>${runs(node, look)}</w:p>`;

  function table(t) {
    const rows = [...t.rows], n = Math.max(...rows.map((r) => r.cells.length));
    // Widths follow the screen, so columns of figures stay narrow.
    const seen = [...rows[0].cells].map((c) => c.getBoundingClientRect().width || 1), total = seen.reduce((a, b) => a + b, 0);
    const width = Array.from({ length: n }, (_, i) => Math.round((TEXT * (seen[i] || total / n)) / total));
    const line = '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="D4DDE4"/>';
    return `<w:tbl><w:tblPr><w:tblW w:w="${TEXT}" w:type="dxa"/><w:tblBorders>${line}<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E3E9EE"/></w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="40" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${width.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${rows.map((r) => {
      const head = r.cells[0].nodeName === "TH";
      return `<w:tr><w:trPr><w:cantSplit/>${head ? "<w:tblHeader/>" : ""}</w:trPr>${[...r.cells].map((c, i) => `<w:tc><w:tcPr><w:tcW w:w="${width[i]}" w:type="dxa"/></w:tcPr>${para(c, "Cell", head ? { b: true, colour: "556877" } : {}, c.classList.contains("v") ? '<w:jc w:val="right"/>' : "")}</w:tc>`).join("")}</w:tr>`;
    }).join("")}</w:tbl><w:p><w:pPr><w:spacing w:after="60" w:line="120" w:lineRule="exact"/></w:pPr></w:p>`;
  }

  function picture(img) {
    const w = 6120130, h = Math.round((w * img.naturalHeight) / img.naturalWidth); // 17 cm wide
    return `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:docPr id="1" name="Map" descr="${xml(img.alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="map.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }

  function body(sheet) {
    return [...sheet.children].map((e) => {
      if (e.nodeName === "H1") return para(e, "Title");
      if (e.nodeName === "H2") return para(e, "Heading1");
      if (e.nodeName === "H3") return para(e, "Heading2");
      if (e.nodeName === "TABLE") return table(e);
      if (e.nodeName === "IMG") return e.naturalWidth ? picture(e) : "";
      const kind = [...e.classList].find((c) => COLOUR[c]);
      return para(e, null, { colour: COLOUR[kind], size: kind === "src" ? 18 : undefined });
    }).join("");
  }

  const style = (id, name, next, ppr, rpr) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${id === "Normal" ? "" : '<w:basedOn w:val="Normal"/>'}<w:next w:val="${next}"/><w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  const STYLES = `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="21"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault></w:docDefaults>
    ${style("Normal", "Normal", "Normal", '<w:spacing w:after="120" w:line="264" w:lineRule="auto"/>', "").replace('w:type="paragraph"', 'w:type="paragraph" w:default="1"')}
    ${style("Title", "Title", "Normal", '<w:spacing w:after="60"/>', '<w:b/><w:sz w:val="44"/>')}
    ${style("Heading1", "heading 1", "Normal", '<w:keepNext/><w:spacing w:before="320" w:after="80"/><w:outlineLvl w:val="0"/>', '<w:b/><w:color w:val="0F766E"/><w:sz w:val="27"/>')}
    ${style("Heading2", "heading 2", "Normal", '<w:keepNext/><w:spacing w:before="160" w:after="60"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="22"/>')}
    ${style("Cell", "Table cell", "Cell", '<w:spacing w:before="30" w:after="30" w:line="240" w:lineRule="auto"/>', '<w:sz w:val="19"/>')}</w:styles>`;
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

  const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

  function zip(files) { // a plain archive, without compression
    const text = new TextEncoder(), parts = [], list = [];
    let at = 0;
    const header = (sig, fields) => { const b = new Uint8Array(fields.reduce((n, [, s]) => n + s, 4)), v = new DataView(b.buffer); v.setUint32(0, sig, true); let o = 4; for (const [x, s] of fields) { s === 2 ? v.setUint16(o, x, true) : v.setUint32(o, x, true); o += s; } return b; };
    for (const [name, data] of files) {
      const n = text.encode(name), d = typeof data === "string" ? text.encode(data) : data, c = crc(d);
      const same = [[0x0800, 2], [0, 2], [0, 2], [0x21, 2], [c, 4], [d.length, 4], [d.length, 4], [n.length, 2], [0, 2]];
      const local = header(0x04034b50, [[20, 2], ...same]);
      list.push(header(0x02014b50, [[20, 2], [20, 2], ...same, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]]), n);
      parts.push(local, n, d); at += local.length + n.length + d.length;
    }
    const size = list.reduce((s, b) => s + b.length, 0);
    return new Blob([...parts, ...list, header(0x06054b50, [[0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [at, 4], [0, 2]])], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  }

  function make(sheet, title) {
    const img = sheet.querySelector("img"), map = img && img.naturalWidth ? Uint8Array.from(atob(img.src.split(",")[1]), (c) => c.charCodeAt(0)) : null;
    const doc = `${HEAD}<w:document ${NS}><w:body>${body(sheet)}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    return zip([
      ["[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
      ["_rels/.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
      ["docProps/core.xml", `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title><dc:creator>Offing</dc:creator></cp:coreProperties>`],
      ["word/document.xml", doc], ["word/styles.xml", `${HEAD}${STYLES}`],
      ["word/_rels/document.xml.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>${map ? `<Relationship Id="rId2" Type="${REL}/image" Target="media/map.jpg"/>` : ""}</Relationships>`],
      ...(map ? [["word/media/map.jpg", map]] : []),
    ]);
  }
  return { make };
})();
