const { createRequestScope, cancelRequestScope } = require('./request');
const LIMIT = 200;
const queryKey = query => JSON.stringify({ ...query, page: 0 });
// 任务归属覆盖成功、失败和收尾。窗口只保存当前最多200张卡片；前组按页重新读取。
function catalogList(adapter) {
  return {
    cancelListRead() {
      const task = this.listTask;
      this.listTask = null;
      if (task) {
        this.interruptedRead = { kind: task.kind, start: task.start };
        cancelRequestScope(task.scope);
      }
      this.setData({ loading: false, loadingMore: false, catalogBusy: false });
    },
    resumeList() {
      this.visible = true;
      const interrupted = this.interruptedRead;
      this.interruptedRead = null;
      if (interrupted?.kind === 'append') return this.loadMore();
      if (interrupted?.kind === 'window') return this.loadWindow(interrupted.start);
      return this.reload();
    },
    async reload() {
      this.cancelListRead(); this.interruptedRead = null;
      if (adapter.prepare) adapter.prepare.call(this);
      const task = { kind: 'reload', scope: createRequestScope(), seq: ++this.sequence };
      this.listTask = task;
      const current = () => this.visible && this.listTask === task && !task.scope.cancelled;
      this.setData({ loading: true, catalogBusy: true, loadingMore: false, error: '', failedRead: '', staleResults: !!this.data.items.length && this.successQuery !== queryKey(this.query(1)) });
      try {
        // 目录及规范化后的查询在影子快照内计算，第一页成功前不改现有目录/卡片。
        const snapshot = { ...this.data };
        const prepared = await adapter.catalog.call(this, snapshot, task.scope, current);
        if (!current()) return;
        const query = this.query(1, { ...snapshot, ...prepared.patch });
        const result = await adapter.list(query, task.scope);
        if (!current()) return;
        if (!result.items.length && result.total > 0) throw Error('内容列表发生变化，请刷新后重试');
        const seen = new Set();
        const items = result.items.filter(row => !seen.has(row.id) && seen.add(row.id)).map(row => adapter.card(row, prepared.directory));
        this.directory = prepared.directory;
        if(this.successQuery !== queryKey(query))this.windowScrolls = new Map();
        this.successQuery = queryKey(query); this.listLoadedAt = Date.now();
        if (this.resetCardFavorites) this.resetCardFavorites();
        this.setData({ ...prepared.patch, items, page: 1, windowStart: 1, windowFull: false, total: result.total, hasMore: result.pageSize < result.total, requestId: result.requestId || '', staleResults: false });
        if (this.syncCardFavorites) this.syncCardFavorites();
      } catch (e) {
        if (current() && e.code !== 'CANCELLED') this.setData({ error: e.message || '内容加载失败', requestId: e.requestId || '', failedRead: 'reload' });
      } finally {
        if (this.listTask === task) { this.listTask = null; this.setData({ loading: false, loadingMore: false, catalogBusy: false }); wx.stopPullDownRefresh(); }
      }
    },
    async loadMore() {
      if (!this.visible || this.listTask || this.data.loading || this.data.loadingMore || this.data.staleResults || !this.data.hasMore || this.data.windowFull) return;
      return this.readListPage(this.data.page + 1, false);
    },
    async readListPage(start, replace) {
      if (!this.visible || this.listTask || this.data.staleResults) return;
      const task = { kind: replace ? 'window' : 'append', start, scope: createRequestScope() };
      this.listTask = task;
      const current = () => this.visible && this.listTask === task && !task.scope.cancelled;
      this.setData({ loadingMore: true, error: '', failedRead: '' });
      try {
        const targetEnd = replace ? Math.min(start + 9, Math.ceil(this.data.total / 20)) : start;
        const rows = []; let result;
        for (let page = start; page <= targetEnd; page++) {
          result = await adapter.list(this.query(page), task.scope);
          if (!current()) return;
          if (!result.items.length && (page - 1) * result.pageSize < result.total) throw Error('内容列表发生变化，请刷新后重试');
          rows.push(...result.items);
          if (page * result.pageSize >= result.total) break;
        }
        const seen = new Set(replace ? [] : this.data.items.map(row => row.id));
        const added = rows.filter(row => !seen.has(row.id) && seen.add(row.id)).map(row => adapter.card(row, this.directory));
        const length = (replace ? 0 : this.data.items.length) + added.length;
        if (length > LIMIT) throw Error('当前组已满，请切换下一组');
        const update = { page: result.page, windowFull: length >= LIMIT || result.page - (replace ? start : this.data.windowStart || 1) >= 9, total: result.total, hasMore: result.page * result.pageSize < result.total, requestId: result.requestId || '' };
        let targetScroll=0;
        if (replace) {
          this.windowScrolls = this.windowScrolls || new Map();
          this.windowScrolls.delete(this.data.windowStart || 1);this.windowScrolls.set(this.data.windowStart || 1,this.viewScrollTop || 0);
          while(this.windowScrolls.size>6)this.windowScrolls.delete(this.windowScrolls.keys().next().value);
          targetScroll=this.windowScrolls.get(start)||0;
          update.items = added; update.windowStart = start; if (this.resetCardFavorites) this.resetCardFavorites();
        }
        else added.forEach((row, i) => { update['items[' + (this.data.items.length + i) + ']'] = row; });
        this.setData(update);
        if (replace) { if (this.scrollToTop) this.setData({retainedScrollTop:(this.viewScrollTop||0)+1},()=>this.setData({retainedScrollTop:targetScroll})); else wx.pageScrollTo?.({ scrollTop: targetScroll, duration: 0 }); this.viewScrollTop=targetScroll; }
        if (this.syncCardFavorites) this.syncCardFavorites();
      } catch (e) {
        if (current() && e.code !== 'CANCELLED') { this.failedWindowStart = replace ? start : null; this.setData({ error: e.message || '加载失败', failedRead: replace ? 'window' : 'append' }); }
      } finally {
        if (this.listTask === task) { this.listTask = null; this.setData({ loadingMore: false }); }
      }
    },
    loadWindow(start) { return this.readListPage(start, true); },
    onPageScroll(event) { this.viewScrollTop=event.scrollTop || 0; },
    onNextWindow() { if (this.data.windowFull && this.data.hasMore) return this.loadWindow(this.data.page + 1); },
    onPreviousWindow() { const start = this.data.windowStart || 1; if (start > 1) return this.loadWindow(Math.max(1, start - 10)); },
    onRetry() { return this.data.failedRead === 'reload' ? this.reload() : this.data.failedRead === 'window' ? this.loadWindow(this.failedWindowStart) : this.loadMore(); }
  };
}
module.exports = { catalogList };
