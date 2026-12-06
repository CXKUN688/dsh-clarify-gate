window.__ModuleLoader__.load({
  id: 'dsh-clarify-gate',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const S = {
      row: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '2px 4px 6px',
        fontSize: 11.5,
        lineHeight: 1.4,
        color: 'var(--dsw-alias-text-2, #8b949e)',
        userSelect: 'none',
      },
      dot: {
        width: 6,
        height: 6,
        borderRadius: '50%',
        background: 'var(--dsw-alias-accent, #1f6feb)',
        flex: '0 0 auto',
      },
      text: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      close: {
        border: 'none',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: 13,
        lineHeight: 1,
        padding: '0 2px',
        opacity: 0.6,
      },
    };

    function ClarifyGateNote() {
      const [open, setOpen] = React.useState(true);
      if (!open) return null;
      return h(
        'div',
        { style: S.row, role: 'note', 'aria-label': '澄清闸门' },
        h('span', { key: 'dot', style: S.dot }),
        h(
          'span',
          { key: 'txt', style: S.text },
          '澄清闸门 · 目标不明时先问 · 回复「直接做」可跳过',
        ),
        h(
          'button',
          {
            key: 'x',
            type: 'button',
            style: S.close,
            title: '隐藏提示',
            'aria-label': '隐藏提示',
            onClick: () => setOpen(false),
          },
          '\u00d7',
        ),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'clarify-gate', order: 60 },
            ClarifyGateNote,
          ),
        );
      },
    };
  },
});
