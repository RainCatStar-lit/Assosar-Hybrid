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
    const list = ctx.make('div', 'grade-list');
    root.append(summary, list);
    if (!snapshot?.loggedIn) return;

    const data = snapshot.state?.modules?.grades;
    const items = Array.isArray(data?.items) ? data.items.slice() : [];
    const semester = snapshot.state?.index?.activeSemester || data?.semester || null;
    if (semester) summary.append(summaryChip(ctx, '学期', semester.name || '当前学期'));
    summary.append(summaryChip(ctx, '科目', `${items.length} 门`));
    if (items.length === 0) {
      list.append(emptyNote(ctx, '尚未同步成绩', snapshot.state ? '当前学期暂无可显示的成绩数据。' : '点击「同步数据」获取成绩。'));
      return;
    }
    for (const item of items) {
      const row = ctx.make('div', 'grade-row');
      const subject = ctx.make('div', 'grade-subject', ctx.firstText(item?.subjectName, item?.subjectEName) || '未命名科目');
      if (ctx.asText(item?.updated)) subject.append(ctx.make('small', '', `更新 ${ctx.displayDateTime(item.updated)}`));
      row.append(subject);
      const score = item?.score === null || item?.score === undefined || item?.score === '' ? '—' : String(item.score);
      const total = item?.totalScore === null || item?.totalScore === undefined || item?.totalScore === '' ? '' : ` / ${item.totalScore}`;
      row.append(ctx.make('div', 'grade-score', `${score}${total}`));
      if (ctx.asText(item?.level)) row.append(ctx.make('span', 'grade-level', item.level));
      list.append(row);
    }
  };

  window.AssosarPlugins.registerPage('grades', render);
})();
