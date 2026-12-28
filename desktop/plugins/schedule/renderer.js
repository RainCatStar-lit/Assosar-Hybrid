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
    const list = ctx.make('div', 'schedule-list');
    root.append(summary, list);
    if (!snapshot?.loggedIn) return;

    const data = snapshot.state?.modules?.schedule;
    const items = Array.isArray(data?.items) ? data.items.slice() : [];
    const range = data?.range;
    if (range) summary.append(summaryChip(ctx, '本周', `${range.startDate || ''} ~ ${range.endDate || ''}`));
    summary.append(summaryChip(ctx, '课程/活动', `${items.length} 项`));
    if (items.length === 0) {
      list.append(emptyNote(ctx, '本周暂无课表', snapshot.state ? '当前周没有课程或活动。' : '点击「同步数据」获取本周课表。'));
      return;
    }
    items.sort((left, right) =>
      String(left?.beginTime || '').localeCompare(String(right?.beginTime || '')) ||
      String(left?.name || '').localeCompare(String(right?.name || '')));
    const groups = new Map();
    for (const item of items) {
      const day = ctx.dateOnly(item?.beginTime) || '未定日期';
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(item);
    }
    for (const [day, entries] of groups) {
      const group = ctx.make('div', 'schedule-day-group');
      group.append(ctx.make('div', 'schedule-day-title', ctx.formatDateHeading(day)));
      for (const entry of entries) {
        const row = ctx.make('div', 'schedule-row');
        const allDay = entry?.isAllDay === true || entry?.isAllDay === 1 || entry?.isAllDay === '1';
        const timeText = allDay ? '全天' : [ctx.timeOnly(entry?.beginTime), ctx.timeOnly(entry?.endTime)].filter(Boolean).join(' - ') || '时间待定';
        row.append(ctx.make('div', 'schedule-time', timeText));
        const info = ctx.make('div', 'schedule-info');
        info.append(ctx.make('div', 'schedule-name', ctx.firstText(entry?.name, entry?.eName, entry?.classInfo?.name) || '未命名活动'));
        const metaParts = [];
        const place = ctx.firstText(entry?.playgroundName, entry?.playgroundEName);
        if (place) metaParts.push(place);
        const teachers = ctx.peopleText(entry?.teacherList);
        if (teachers) metaParts.push(teachers);
        if (ctx.asText(entry?.remark)) metaParts.push(entry.remark.trim());
        if (metaParts.length) info.append(ctx.make('div', 'schedule-meta', metaParts.join(' · ')));
        row.append(info);
        group.append(row);
      }
      list.append(group);
    }
  };

  window.AssosarPlugins.registerPage('schedule', render);
})();
