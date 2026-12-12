const { createRequestScope, cancelRequestScope } = require('./request');
const { FlowWindow } = require('./flow-window');
const pageCache = require('./catalog-page-cache');
const queryKey = query => JSON.stringify({ ...query, page: 0 });
function catalogList(adapter) {
  return {
    cacheEnabled() {
      if (!adapter.persistCache) return false;
      try { return typeof adapter.persistCache === 'function' ? !!adapter.persistCache.call(this) : !!adapter.persistCache; } catch (_) { return false; }
    },
    cacheScope() {
      try { return typeof adapter.cacheScope === 'function' ? adapter.cacheScope.call(this) : (adapter.cacheScope || 'catalog'); } catch (_) { return 'catalog'; }
    },
    cacheCards(query, page, rows, meta) {
      if (!this.cacheEnabled()) return;
      pageCache.put(this.cacheScope(), query, page || query.page || 1, rows, meta);
    },
    cachedCards(query, page) {
      return this.cacheEnabled() ? pageCache.get(this.cacheScope(), query, page) : null;
    },
    cachedMeta(query) {
      return this.cacheEnabled() ? pageCache.getMeta(this.cacheScope(), query) : null;
    },
    cancelListRead() {
      const task = this.listTask; this.listTask = null;
      if (task) { this.interruptedRead = { kind: task.kind, start: task.start }; cancelRequestScope(task.scope); }
      clearTimeout(this.flowTimer); this.flowTimer = null;
      this.setData({ loading: false, loadingMore: false, catalogBusy: false });
    },
    resumeList() {
      this.visible = true;
      const interrupted = this.interruptedRead; this.interruptedRead = null;
      if (interrupted?.kind === 'append') return this.loadMore();
      if (interrupted?.kind === 'restore') return this.renderFlow();
      if (interrupted || !this.data.page || Date.now() - (this.listLoadedAt || 0) > 300000 || this.successQuery !== queryKey(this.query(1))) return this.reload();
      return this.renderFlow();
    },
    async reload() {
      this.cancelListRead(); this.interruptedRead = null;
      if (adapter.prepare) adapter.prepare.call(this);
      const task = { kind: 'reload', scope: createRequestScope(), seq: ++this.sequence }; this.listTask = task;
      const current = () => this.visible && this.listTask === task && !task.scope.cancelled;
      this.setData({ loading: true, catalogBusy: true, loadingMore: false, error: '', failedRead: '', staleResults: !!this.data.items.length && this.successQuery !== queryKey(this.query(1)) });
      let cachedFirst = false;
      try {
        if (this.cacheEnabled()) pageCache.prune();
        const snapshot = { ...this.data }, prepared = await adapter.catalog.call(this, snapshot, task.scope, current);
        if (!current()) return;
        const query = this.query(1, { ...snapshot, ...prepared.patch });
        const cached = this.cachedCards(query, 1), meta = cached?.length ? this.cachedMeta(query) : null;
        if (cached?.length) {
          cachedFirst = true;
          this.directory = prepared.directory;
          if (this.resetCardFavorites) this.resetCardFavorites();
          this.flow = new FlowWindow(this.flowWidth(), this.flowColumns());
          this.flow.add(1, cached);
          this.flowOrigin = 0; this.flowTop = 0; this.flowRenderKey = '';
          this.setData({ ...prepared.patch, items: this.flow.visible(0, this.flowViewport()), flowHeight: this.flow.height, page: 1, total: meta?.total ?? cached.length, hasMore: meta ? meta.total > (meta.pageSize || cached.length) : cached.length >= 20, requestId: '', staleResults: false, restoreError: '' }, () => { this.setFlowScroll(0); this.measureFlow(); });
          if (this.syncCardFavorites) this.syncCardFavorites();
        }
        const result = await adapter.list(query, task.scope);
        if (!current()) return;
        if (!result.items.length && result.total > 0) throw Error('内容列表发生变化，请刷新重试');
        this.directory = prepared.directory; this.successQuery = queryKey(query); this.listLoadedAt = Date.now();
        if (!cachedFirst && this.resetCardFavorites) this.resetCardFavorites();
        const cards = result.items.map(row => adapter.card(row, this.directory));
        this.cacheCards(query, 1, cards, { total: result.total, pageSize: result.pageSize });
        if (cachedFirst && (this.viewScrollTop || 0) > 2) {
          this.setData({ total: result.total, hasMore: result.pageSize < result.total, requestId: result.requestId || '', staleResults: false, restoreError: '' });
        } else {
          this.flow = new FlowWindow(this.flowWidth(), this.flowColumns());
          this.flow.add(1, cards);
          this.flowOrigin = 0; this.flowTop = 0; this.flowRenderKey = '';
          this.setData({ ...prepared.patch, items: this.flow.visible(0, this.flowViewport()), flowHeight: this.flow.height, page: 1, total: result.total, hasMore: result.pageSize < result.total, requestId: result.requestId || '', staleResults: false, restoreError: '' }, () => { this.setFlowScroll(0); this.measureFlow(); });
          if (this.syncCardFavorites) this.syncCardFavorites();
        }
      } catch (e) { if (current() && e.code !== 'CANCELLED') this.setData({ error: e.message || '内容加载失败', requestId: e.requestId || '', failedRead: 'reload' }); }
      finally { if (this.listTask === task) { this.listTask = null; this.setData({ loading: false, loadingMore: false, catalogBusy: false }); wx.stopPullDownRefresh(); } }
    },
    flowColumns() { return typeof adapter.columns === 'function' ? adapter.columns.call(this) : adapter.columns; },
    flowWidth() { if (adapter.flowWidth) return adapter.flowWidth.call(this); const v = require('./viewport').viewport(); return Math.max(160, v.contentWidth - 28 - (this.data.railOpen ? (v.width >= 700 ? 112 : 78) : 0)); },
    flowViewport() { return this.data.viewportHeight || wx.getWindowInfo().windowHeight || 700; },
    measureFlow() {
      if (!wx.createSelectorQuery) return;
      wx.nextTick(() => wx.createSelectorQuery().in(this).select('.flow-canvas').boundingClientRect(rect => {
        if (rect && this.visible) { this.flowOrigin = rect.top + (this.viewScrollTop || 0); this.flowTop = Math.max(0, (this.viewScrollTop || 0) - this.flowOrigin); this.renderFlow(); }
      }).exec());
    },
    setFlowScroll(top) { this.viewScrollTop = top; if (this.scrollToTop) this.setData({ retainedScrollTop: top + 1 }, () => this.setData({ retainedScrollTop: top })); else wx.pageScrollTo?.({ scrollTop: top, duration: 0 }); },
    resizeFlow() {
      if (!this.flow) return;
      const anchor = this.flow.anchor(this.flowTop || 0); this.flow.setColumns(this.flowColumns(), this.flowWidth()); this.flowTop = this.flow.anchorTop(anchor);
      this.setData({ flowHeight: this.flow.height }); this.setFlowScroll((this.flowOrigin || 0) + this.flowTop); this.renderFlow(); this.measureFlow();
    },
    async loadMore() {
      if (!this.visible || this.listTask || this.data.loading || this.data.loadingMore || this.data.staleResults || !this.data.hasMore || this.data.failedRead === 'append') return;
      return this.readListPage(this.data.page + 1);
    },
    async readListPage(page) {
      if (!this.visible || this.listTask || !this.flow || this.data.staleResults) return;
      const task = { kind: 'append', start: page, scope: createRequestScope() }; this.listTask = task;
      const current = () => this.visible && this.listTask === task && !task.scope.cancelled;
      this.setData({ loadingMore: true, error: '', failedRead: '' });
      try {
        const query = this.query(page), meta = this.cachedMeta(query), cached = this.cachedCards(query, page);
        let result = null, cards = cached;
        if (cards && meta && Number.isSafeInteger(meta.total)) {
          if (!cards.length && (page - 1) * (meta.pageSize || 20) < meta.total) throw Error('内容列表发生变化，请刷新重试');
        } else {
          result = await adapter.list(query, task.scope);
          if (!current()) return;
          if (!result.items.length && (page - 1) * result.pageSize < result.total) throw Error('内容列表发生变化，请刷新重试');
          cards = result.items.map(row => adapter.card(row, this.directory));
          this.cacheCards(query, page, cards, { total: result.total, pageSize: result.pageSize });
        }
        if (!current()) return;
        this.flow.add(page, cards);
        const total = result?.total ?? meta?.total ?? this.data.total, pageSize = result?.pageSize ?? meta?.pageSize ?? cards.length;
        this.setData({ page, total, hasMore: page * pageSize < total, requestId: result?.requestId || this.data.requestId || '', flowHeight: this.flow.height }); this.publishFlow();
      } catch (e) { if (current() && e.code !== 'CANCELLED') this.setData({ error: e.message || '加载失败', failedRead: 'append' }); }
      finally { if (this.listTask === task) { this.listTask = null; this.setData({ loadingMore: false }); } }
    },
    publishFlow() {
      if (!this.flow) return;
      this.flow.remember(this.data.items || []);
      const items = this.flow.visible(this.flowTop || 0, this.flowViewport()), favoriteMap = {};
      const renderKey = items.map(row => [row.key || row.id, row.flowStyle, row.flowPending, row.flowUnavailable, row.coverFailed, row.coverAttempt, row.coverRetrying].join(':')).join('|');
      if (renderKey === this.flowRenderKey) return;
      this.flowRenderKey = renderKey;
      for (const row of items) if (this.data.favoriteMap?.[row.id] !== undefined) favoriteMap[row.id] = this.data.favoriteMap[row.id];
      this.setData({ items, flowHeight: this.flow.height, ...(this.data.favoriteMap ? { favoriteMap } : {}) });
      if (this.syncCardFavorites) this.syncCardFavorites();
    },
    async renderFlow(silent = false, top = null) {
      if (!this.visible || !this.flow) return;
      if (!silent) this.publishFlow();
      if (this.listTask || this.data.staleResults || this.data.restoreError) return;
      const flow = this.flow, position = top === null ? (this.flowTop || 0) : top;
      const missing = flow.missing(position, this.flowViewport());
      if (!missing.length) return;
      const task = { kind: 'restore', start: missing[0], scope: createRequestScope() }; this.listTask = task; this.setData({ restoreError: '' });
      const current = () => this.visible && this.listTask === task && this.flow === flow && !task.scope.cancelled;
      try {
        // 仅恢复视口附近已浏览的页；本机缓存优先，未命中才请求网络，silent 用于回顶前静默补齐首页。
        for (const page of missing) {
          const query = this.query(page), cached = this.cachedCards(query, page);
          if (cached) { flow.restore(page, cached); continue; }
          const result = await adapter.list(query, task.scope);
          if (!current()) return;
          const cards = result.items.map(row => adapter.card(row, this.directory));
          flow.restore(page, cards);
          this.cacheCards(query, page, cards, { total: result.total, pageSize: result.pageSize });
        }
        if (current() && !silent) this.publishFlow();
      } catch (e) { if (current() && e.code !== 'CANCELLED') this.setData({ restoreError: '旧页加载失败', failedRead: 'restore' }); }
      finally { if (this.listTask === task) { this.listTask = null; if (!silent && !this.data.restoreError && flow.missing(position, this.flowViewport()).length) this.renderFlow(); } }
    },
    onPageScroll(event) { this.viewScrollTop = event.scrollTop || 0; this.flowTop = Math.max(0, this.viewScrollTop - (this.flowOrigin || 0)); if (!this.flowTimer) this.flowTimer = setTimeout(async () => { this.flowTimer = null; await this.renderFlow(); if (this.flow && this.flow.height - this.flowTop - this.flowViewport() < 220) this.loadMore(); }, 60); },
    onRetry() { const kind = this.data.failedRead; this.setData({ failedRead: '', restoreError: '' }); return kind === 'reload' ? this.reload() : kind === 'restore' ? this.renderFlow() : this.loadMore(); }
  };
}
module.exports = { catalogList };
