"""Chat typography adapter; upstream scientific style and palette stay intact."""
import re
import unicodedata
from typing import NamedTuple


class Typography(NamedTuple):
    title: float
    body: float
    tick: float
    note: float
    font: str
    columns: int


def typography(lang):
    # English is larger than the former print defaults, but smaller than Chinese.
    # `note` is deliberately one step below `tick`: footnotes and annotations must
    # not read as primary labels.
    return (Typography(20, 14, 10.5, 9, 'Microsoft YaHei', 18) if lang == 'zh'
            else Typography(18, 12, 9.5, 8, 'Arial', 24))


# Light fills for grouped graph clusters and qualitative (category) heatmaps.
# They stay background colours: text and marks on top keep their contrast.
GROUP_FILLS = ['#EAF2FB', '#FBEAF0', '#EAF7EC', '#FDF4E3', '#F0EAFB', '#E8F6F6']

# One discrete fill per qualitative state. Order is meaningful only as a stable
# mapping between the state label and its swatch, never as a measurement ramp.
STATE_FILLS = ['#D8E8F5', '#D7EEDD', '#FBEBCF', '#F3D9D5', '#E6DEF2', '#DBEEF0']


def scaled(fonts, scale=1.0, title_scale=None, note_scale=None, columns=None):
    """Return a scaled copy of one typography record; every render path uses it."""
    scale = 1.0 if not scale else float(scale)
    title = fonts.title * (float(title_scale) if title_scale else scale)
    note = fonts.note * (float(note_scale) if note_scale else scale)
    return Typography(round(title, 2), round(fonts.body * scale, 2),
                      round(fonts.tick * scale, 2), round(note, 2), fonts.font,
                      int(columns) if columns else fonts.columns)


def display_width(text):
    return sum(2 if unicodedata.east_asian_width(c) in ('W', 'F') else 1 for c in text)


def wrap_label(text, columns=18):
    """Preserve wording and numeric/Latin tokens while wrapping by visual width."""
    closing = '）)】」』，。；：！？、,.!?;:%'
    lines = []
    for original in str(text).replace('\\n', '\n').split('\n'):
        current, width = '', 0
        tokens = re.findall(r'[A-Za-z0-9]+(?:[.,–−-][A-Za-z0-9]+)*|.', original)
        for token in tokens:
            size = display_width(token)
            if current and width + size > columns and token not in closing:
                lines.append(current)
                current, width = '', 0
            current += token
            width += size
        lines.append(current)
    return '\n'.join(lines)
