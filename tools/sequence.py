"""Deterministic sequence layout; positions are never supplied by the model."""
from matplotlib.patches import Rectangle, FancyArrowPatch
from nature_style import ACADEMIC, GREY
from chart_style import typography, wrap_label


def sequence(ax, data, lang='zh'):
    fonts = typography(lang)
    people, messages = data['participants'], data['messages']
    if len(set(people)) != len(people) or len(people) < 2 or len(people) > 8:
        raise ValueError('sequence needs 2–8 unique participants')
    indices = {name: i for i, name in enumerate(people)}
    n = len(messages)
    ax.set_xlim(-0.6, len(people) - 0.2)
    ax.set_ylim(n + 1.5, -1)
    ax.axis('off')
    for i, name in enumerate(people):
        ax.add_patch(Rectangle((i - .4, -.65), .8, .65,
                              facecolor=GREY['fill'], edgecolor=ACADEMIC[3], lw=.8))
        ax.text(i, -.32, wrap_label(name, fonts.columns), ha='center', va='center', fontsize=fonts.body)
        ax.plot([i, i], [0, n + 1], '--', color=GREY['line'], lw=.7)
    for block in data.get('blocks', []):
        start, end = block['start'], block['end']
        if not 0 <= start <= end < n:
            raise ValueError('block indices must be inside messages')
        ax.add_patch(Rectangle((-.5, start + .35), len(people), end - start + 1,
                              fill=False, edgecolor=GREY['line'], lw=.7))
        ax.text(-.45, start + .38, block['label'], va='bottom', fontsize=fonts.tick,
                bbox=dict(facecolor='white', edgecolor='none', pad=1))
    for row, message in enumerate(messages):
        if message['from'] not in indices or message['to'] not in indices:
            raise ValueError('message endpoint must name a participant')
        a, b = indices[message['from']], indices[message['to']]
        y = row + .8
        style = '--' if message.get('dashed') else '-'
        if a == b:
            ax.plot([a, a + .4, a + .4], [y, y, y + .3], style,
                    color=ACADEMIC[3], lw=.8)
            ax.add_patch(FancyArrowPatch((a + .4, y + .3), (a, y + .3),
                                        arrowstyle='-|>', mutation_scale=9,
                                        color=ACADEMIC[3], lw=.8, linestyle=style))
            ax.text(a + .05, y - .09, wrap_label(message['label'], fonts.columns), fontsize=fonts.tick,
                    va='bottom', ha='left')
        else:
            ax.add_patch(FancyArrowPatch((a, y), (b, y), arrowstyle='-|>',
                                        mutation_scale=9, color=ACADEMIC[3],
                                        lw=.8, linestyle=style))
            ax.text((a + b) / 2, y - .09, wrap_label(message['label'], fonts.columns), fontsize=fonts.tick,
                    ha='center', va='bottom')
