const MAX_PAGES = 24, MAX_NODES = 100;
// 估算 meta 区（风格标签 + 面积 + 地址）在给定卡片宽度下折成几行。
// 与 index.wxml 的 design-card-meta 渲染保持一致：styles + area + address 一个 flex-wrap 容器。
function metaRowCount(chips, cardWidth) {
  if (!chips || !chips.length) return 0;
  const inner = Math.max(60, cardWidth - 20); // design-info 左右各 10px padding
  let rows = 1, used = 0;
  for (const text of chips) {
    const units = [...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : .55), 0);
    const width = units * 10 + 12 + 6; // 字宽 + chip padding + gap
    if (used > 0 && used + width > inner) { rows++; used = width; } else used += width;
  }
  return rows;
}
// 仅保留编号和几何元数据；业务正文驻留更多已浏览页，渲染最多100卡，不落盘。
class FlowWindow {
  constructor(width, columns = 1) {
    this.pages = []; this.cache = new Map(); this.seen = new Set(); this.height = 0;
    this.width = width; this.columns = columns === 2 ? 2 : 1; this.configure();
  }
  configure() {
    // 选材固定双列，其余固定单列；双列按行等高排列，不使用最短列瀑布流。
    this.gap = 10; this.cardWidth = (this.width - this.gap * (this.columns - 1)) / this.columns;
    this.ends = Array(this.columns).fill(0); this.nextColumn = 0;
  }
  layout(slot) {
    const column = this.nextColumn; this.nextColumn = (column + 1) % this.columns;
    slot.left = column * (this.cardWidth + this.gap); slot.top = this.ends[column]; slot.width = this.cardWidth;
    const lines = slot.titleUnits > Math.max(6, (this.cardWidth - 20) / 14) ? 2 : 1;
    // 文字区高度按实际内容弹性计算。原 46px = 上下 padding 18 + 附加内容预留 28；
    // 有 meta/设计师时用实际高度「替换」那 28px 预留（不是叠加，否则会多出空白）。
    // 无附加内容的卡片（材料卡等）仍走 46 + copyExtra，保持原高度不变。
    const metaRows = metaRowCount(slot.metaChips, this.cardWidth);
    const metaHeight = metaRows ? 6 + metaRows * 17 + (metaRows - 1) * 6 : 0;
    const designerHeight = slot.hasDesigner ? 24 : 0; // margin 上下各4 + line-height 16
    // 材料卡：标题 1~2 行 + 最多 2 行规格 + 品牌行，按实际内容算，避免固定预留造成下方空白。
    if (slot.materialCard) {
      const specHeight = slot.specCount * 16; // card-spec line-height 16px
      const brandHeight = slot.hasBrand ? 17 : 0; // margin-top 2 + line-height 15
      slot.copy = 18 + lines * 20 + specHeight + brandHeight + (Number(slot.copyExtra) || 0);
    } else {
      // 原 28px 预留为下限：只有少量 meta 时也不会比旧版矮。
      const extra = Math.max(28, metaHeight + designerHeight);
      const base = 18 + extra;
      slot.copy = base + (this.columns === 2 ? 2 : lines) * 21 + (Number(slot.copyExtra) || 0);
    }
    const baseImage = this.columns === 2 ? this.cardWidth : Math.round(Math.min(260, this.width * .5));
    const aspect = Math.max(.65, Math.min(1.85, Number(slot.aspect) || 1));
    const maxImage = this.columns === 2 ? Math.round(this.cardWidth * 1.8) : Math.round(Math.min(340, this.width * .9));
    const measured = Math.min(maxImage, Math.max(baseImage * .62, baseImage * aspect));
    // 默认比例必须保留双列的精确 cardWidth，避免奇数宽度取整后同行不等高。
    slot.imageHeight = aspect === 1 ? baseImage : Math.round(measured);
    slot.height = slot.imageHeight + slot.copy;
    this.ends[column] += slot.height + this.gap;
  }
  add(page, rows) {
    const slots = [];
    for (const row of rows) {
      const id = row.key || row.id;
      if (this.seen.has(id)) continue;
      this.seen.add(id);
      const titleUnits = [...String(row.title || '')].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : .55), 0);
      // 固定封面框，图片下载或原始比例不同均不改变旧卡片位置。
      // 存 meta 原始内容，布局时按当前卡片宽度动态算行数（横竖屏切换重排也准确）。
      const metaChips = [];
      if (row.areaTag && row.areaTag.name) metaChips.push(String(row.areaTag.name));
      for (const style of (row.styles || [])) metaChips.push(String(style?.name || ''));
      if (row.area) metaChips.push('面积 ' + row.area + '㎡');
      if (row.address) metaChips.push(String(row.address));
      // 材料卡由 attributes/brandName 判断（灵感卡没有这些字段），只渲染前两条规格。
      const materialCard = Array.isArray(row.attributes);
      const slot = { id, titleUnits, metaChips, hasDesigner: !!row.designerName, materialCard, specCount: materialCard ? Math.min(2, row.attributes.length) : 0, hasBrand: materialCard && !!row.brandName, copyExtra: Number(row.flowCopyExtra) || 0, aspect: Number(row.flowAspect) || 0 };
      this.layout(slot); slots.push(slot);
    }
    this.pages.push({ page, slots }); this.put(page, rows); this.height = Math.max(...this.ends, 0);
  }
  put(page, rows) { this.cache.delete(page); this.cache.set(page, rows); while (this.cache.size > MAX_PAGES) this.cache.delete(this.cache.keys().next().value); }
  range(top, viewport) { const low = Math.max(0, top - viewport), high = top + viewport * 2; return this.pages.filter(p => p.slots.some(s => s.top + s.height >= low && s.top <= high)); }
  missing(top, viewport) { return this.range(top, viewport).filter(p => !this.cache.has(p.page)).map(p => p.page).slice(0, MAX_PAGES); }
  restore(page, rows) { this.put(page, rows); }
  // 返回当前列表已加载页的完整条目（按页与项目顺序），供预览跨项目切换，不受渲染窗口裁剪影响。
  loadedRows() {
    const rows = [];
    for (const p of this.pages) {
      const pageRows = this.cache.get(p.page);
      if (pageRows) rows.push(...pageRows);
    }
    return rows;
  }
  clearCoverState() {
    for (const rows of this.cache.values()) for (const row of rows) {
      row.coverFailed = false; row.coverAttempt = 0; row.coverRetrying = false;
    }
  }
  remember(items) {
    const previous = new Map(items.map(row => [row.key || row.id, row]));
    for (const rows of this.cache.values()) for (const row of rows) {
      const old = previous.get(row.key || row.id);
      if (old && !old.flowPending && !old.flowUnavailable) for (const key of ['coverFailed', 'coverAttempt', 'coverRetrying']) if (old[key] !== undefined) row[key] = old[key];
    }
  }
  visible(top, viewport) {
    const result = [], low = Math.max(0, top - viewport), high = top + viewport * 2;
    for (const p of this.range(top, viewport)) {
      const rows = this.cache.get(p.page);
      if (rows) { this.cache.delete(p.page); this.cache.set(p.page, rows); }
      const byId = new Map((rows || []).map(row => [row.key || row.id, row]));
      for (const slot of p.slots) {
        if (slot.top + slot.height < low || slot.top > high) continue;
        const row = byId.get(slot.id);
        result.push({ ...(row || { id: slot.id, key: slot.id, title: '', flowPending: !rows, flowUnavailable: !!rows }), flowStyle: `left:${slot.left}px;top:${slot.top}px;width:${slot.width}px;height:${slot.height}px`, flowImageHeight: slot.imageHeight, flowDelay: `${Math.min(result.length * 16, 160)}ms` });
        if (result.length >= MAX_NODES) return result;
      }
    }
    return result;
  }
  anchor(top) { let best; for (const p of this.pages) for (const slot of p.slots) if (slot.top <= top && (!best || slot.top > best.top)) best = slot; return { id: best?.id, delta: best ? top - best.top : 0 }; }
  anchorTop(anchor) { for (const p of this.pages) { const slot = p.slots.find(s => s.id === anchor.id); if (slot) return Math.max(0, slot.top + anchor.delta); } return 0; }
  setAspect(id, aspect) {
    let changed = false;
    for (const p of this.pages) for (const slot of p.slots) if (slot.id === id && slot.aspect !== aspect) { slot.aspect = aspect; changed = true; }
    if (!changed) return false;
    this.configure();
    for (const p of this.pages) for (const slot of p.slots) this.layout(slot);
    this.height = Math.max(...this.ends, 0);
    return true;
  }
  resize(width) { this.width = width; this.configure(); for (const p of this.pages) for (const slot of p.slots) this.layout(slot); this.height = Math.max(...this.ends, 0); }
  setColumns(columns, width = this.width) { this.columns = columns === 2 ? 2 : 1; this.width = width; this.configure(); for (const p of this.pages) for (const slot of p.slots) this.layout(slot); this.height = Math.max(...this.ends, 0); }
}
module.exports = { FlowWindow, MAX_PAGES, MAX_NODES };
