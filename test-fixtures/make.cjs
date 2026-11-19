const { PDFDocument, StandardFonts, rgb, PDFName, PDFString, PDFArray, PDFNumber, degrees } = require('pdf-lib');
const fs = require('fs');
(async () => {
  // 48-page "score" with an outline and internal + external links
  const doc = await PDFDocument.create();
  doc.setTitle('Etude in E minor'); doc.setAuthor('Ni$H');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = [];
  for (let i = 1; i <= 48; i++) {
    const p = doc.addPage([595.28, 841.89]);
    pages.push(p);
    p.drawText(`Etude in E minor - page ${i}`, { x: 60, y: 790, size: 14, font: bold });
    p.drawText(i % 12 === 1 ? `Section ${'ABCD'[Math.floor(i/12)]} allegro moderato` : `Bars ${i*8-7} to ${i*8}`, { x: 60, y: 765, size: 11, font });
    for (let s = 0; s < 8; s++) {
      const y0 = 700 - s * 80;
      for (let l = 0; l < 5; l++) p.drawLine({ start: { x: 60, y: y0 - l * 7 }, end: { x: 535, y: y0 - l * 7 }, thickness: 0.6 });
      for (let n = 0; n < 12; n++) p.drawEllipse({ x: 90 + n * 37, y: y0 - ((n * 7 + s * 3 + i) % 9) * 3.5, xScale: 4, yScale: 3, color: rgb(0.1,0.1,0.1) });
    }
    p.drawText(`${i}`, { x: 292, y: 30, size: 10, font });
    if (i === 2) p.drawText('allegro here too', { x: 300, y: 765, size: 11, font });
  }
  // links on page 1: internal to page 30, external URL
  const p1 = pages[0];
  p1.drawText('Go to page 30', { x: 60, y: 60, size: 12, font, color: rgb(0,0,0.8) });
  p1.drawText('Visit example.com', { x: 300, y: 60, size: 12, font, color: rgb(0,0,0.8) });
  const ctx = doc.context;
  const link1 = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [58, 55, 150, 75], Border: [0,0,0], Dest: [pages[29].ref, PDFName.of('XYZ'), null, null, null] });
  const link2 = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [298, 55, 420, 75], Border: [0,0,0], A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/') } });
  p1.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link1), ctx.register(link2)]));
  // outline
  const outlineRef = ctx.nextRef();
  const items = [['[A] Exposition', 0], ['[B] Cantabile', 12], ['[C] Sviluppo', 24], ['[D] Coda', 36]];
  const refs = items.map(() => ctx.nextRef());
  items.forEach(([title, pg], i) => {
    const dict = { Title: PDFString.of(title), Parent: outlineRef, Dest: [pages[pg].ref, PDFName.of('XYZ'), null, null, null] };
    if (i > 0) dict.Prev = refs[i-1];
    if (i < items.length - 1) dict.Next = refs[i+1];
    ctx.assign(refs[i], ctx.obj(dict));
  });
  ctx.assign(outlineRef, ctx.obj({ Type: 'Outlines', First: refs[0], Last: refs[refs.length-1], Count: items.length }));
  doc.catalog.set(PDFName.of('Outlines'), outlineRef);
  fs.writeFileSync('etude-48.pdf', await doc.save());

  // small 3-page doc, page 2 rotated 90
  const s = await PDFDocument.create();
  for (let i = 1; i <= 3; i++) {
    const p = s.addPage([595.28, 841.89]);
    p.drawText(`Setlist page ${i}`, { x: 60, y: 780, size: 20, font: await s.embedFont(StandardFonts.Helvetica) });
    if (i === 2) p.setRotation(degrees(90));
  }
  fs.writeFileSync('setlist-3.pdf', await s.save());

  // 400-page doc for performance
  const big = await PDFDocument.create();
  const bf = await big.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 400; i++) { const p = big.addPage([612, 792]); p.drawText(`Big page ${i} lorem ipsum dolor`, { x: 50, y: 740, size: 18, font: bf }); for (let l=0;l<30;l++) p.drawText(`Line ${l} of page ${i} with some text to search through`, {x:50,y:700-l*20,size:10,font:bf}); }
  fs.writeFileSync('big-400.pdf', await big.save());

  // 1 s sine wav
  const sr = 22050, n = sr;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(i / sr * 2 * Math.PI * 440) * 8000), 44 + i * 2);
  fs.writeFileSync('take.wav', buf);
  console.log('fixtures ok');
})();
