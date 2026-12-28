'use strict';

(() => {
  const summaryChip = (ctx, label, value) => {
    const chip = ctx.make('span', 'summary-chip');
    chip.append(ctx.make('span', '', label));
    if (value !== undefined && value !== null && value !== '') chip.append(ctx.make('strong', '', value));
    return chip;
  };
  const emptyNote = (ctx, title, text) => {
    const note = ctx.make('div', 'empty-note');
    note.append(ctx.make('strong', '', title), ctx.make('span', '', text));
    return note;
  };

  const render = ctx => {
    const snapshot = ctx.getSnapshot();
    const root = ctx.container;
    ctx.clear(root);
    const summary = ctx.make('div', 'summary-row');
    const list = ctx.make('div', 'card-list');
    root.append(summary, list);
    if (!snapshot?.loggedIn) return;

    const data = snapshot.state?.modules?.assignments;
    const items = Array.isArray(data?.items) ? data.items.slice() : [];
    items.sort((left, right) =>
      String(left?.endTime || '9999').localeCompare(String(right?.endTime || '9999')) ||
      String(left?.name || '').localeCompare(String(right?.name || '')));
    const semester = snapshot.state?.index?.activeSemester || data?.semester || null;
    if (semester) summary.append(summaryChip(ctx, '当前学期', `${semester.name || '当前学期'}${semester.begin ? ` · ${semester.begin} ~ ${semester.end}` : ''}`));
    summary.append(summaryChip(ctx, '作业', `${items.length} 项`));
    const attachmentItems = snapshot.state?.modules?.attachments?.items;
    if (Array.isArray(attachmentItems)) summary.append(summaryChip(ctx, '附件链接', `${attachmentItems.length} 个`));

    if (!snapshot.state) {
      list.append(emptyNote(ctx, '尚未同步作业', '点击右上角「同步数据」，作业信息会出现在这里。'));
      return;
    }
    if (items.length === 0) {
      list.append(emptyNote(ctx, '当前学期暂无作业', '如果刚才同步过，可能是当前学期没有作业数据。'));
      return;
    }
    const attachmentCounts = new Map();
    if (Array.isArray(attachmentItems)) {
      for (const attachment of attachmentItems) {
        const id = String(attachment?.assignmentId ?? '');
        attachmentCounts.set(id, (attachmentCounts.get(id) || 0) + 1);
      }
    }
    for (const item of items) {
      const card = ctx.make('article', 'assignment-card');
      const subject = ctx.firstText(item?.subjectName, item?.subjectEName) || '未分科';
      card.append(ctx.make('span', 'subject-pill', subject));
      const main = ctx.make('div', 'assignment-main');
      main.append(ctx.make('h3', 'assignment-title', ctx.firstText(item?.name, item?.learningTaskName) || '未命名作业'));
      const meta = ctx.make('div', 'assignment-meta');
      if (ctx.asText(item?.endTime)) meta.append(ctx.make('span', '', `截止 ${ctx.displayDateTime(item.endTime)}`));
      else meta.append(ctx.make('span', '', '未设置截止时间'));
      const count = attachmentCounts.get(String(item?.id ?? '')) || 0;
      if (count > 0) meta.append(ctx.make('span', 'attachment-badge', `${count} 个附件`));
      main.append(meta);
      card.append(main);
      list.append(card);
    }
  };

  window.AssosarPlugins.registerPage('assignments', render);
})();
