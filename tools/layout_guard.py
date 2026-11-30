"""Post-layout text-overlap audit and role-based repair.

Matplotlib gives exact rendered text extents, so overlap is measured, never
estimated. Repairs escalate per role (wrap -> rotate -> shrink -> relocate) and
every applied action plus any residual overlap is reported back to the caller.
"""
import math

from matplotlib.text import Text
from matplotlib.ticker import MaxNLocator

from chart_style import wrap_label, display_width

TOL = 2.0  # display px of intersection tolerated on both axes


def _items(fig):
    items = []
    for ax in fig.axes:
        for axis, role in ((ax.xaxis, 'xtick'), (ax.yaxis, 'ytick')):
            low, high = (ax.get_xlim() if role == 'xtick' else ax.get_ylim())
            locs = axis.get_ticklocs()
            labels = axis.get_ticklabels()
            for index, label in enumerate(labels):
                # Stale out-of-view tick labels are clipped at save time; counting
                # them would report overlaps the delivered image does not have.
                if index < len(locs) and not (low <= locs[index] <= high):
                    continue
                if label.get_visible() and label.get_text().strip():
                    items.append((label, role, ax))
        for label, role in ((ax.xaxis.label, 'xlabel'), (ax.yaxis.label, 'ylabel')):
            if label.get_visible() and label.get_text().strip():
                items.append((label, role, ax))
        if ax.get_title().strip():
            items.append((ax.title, 'title', ax))
        leg = _legend_of(ax)
        if leg is not None:
            for text in leg.get_texts():
                if text.get_text().strip():
                    items.append((text, 'legend', ax))
            if leg.get_title().get_text().strip():
                items.append((leg.get_title(), 'legend', ax))
        for text in ax.texts:
            if text.get_visible() and text.get_text().strip():
                items.append((text, 'text', ax))
    suptitle = getattr(fig, '_suptitle', None)
    if suptitle is not None and suptitle.get_text().strip():
        items.append((suptitle, 'title', None))
    return items


def _corners(artist, renderer):
    """True oriented text rectangle. get_window_extent is the axis-aligned
    enclosing box, which for rotated labels intersects neighbours that do not
    actually touch; rebuild the rotated rect from the unrotated size + angle."""
    bb = artist.get_window_extent(renderer)
    angle = artist.get_rotation() % 360
    if angle < 1e-6 or angle > 360 - 1e-6:
        return ((bb.x0, bb.y0), (bb.x1, bb.y0), (bb.x1, bb.y1), (bb.x0, bb.y1))
    saved = artist.get_rotation()
    artist.set_rotation(0)
    flat = artist.get_window_extent(renderer)
    artist.set_rotation(saved)
    w, h = flat.width, flat.height
    c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    rot = [(x * c - y * s, x * s + y * c) for x, y in ((0, 0), (w, 0), (w, h), (0, h))]
    minx = min(p[0] for p in rot)
    miny = min(p[1] for p in rot)
    return tuple((bb.x0 + x - minx, bb.y0 + y - miny) for x, y in rot)


def _penetration(pa, pb):
    """Min SAT penetration over both rects' edge normals; <=TOL means apart."""
    best = math.inf
    for poly in (pa, pb):
        for i in range(4):
            x1, y1 = poly[i]
            x2, y2 = poly[(i + 1) % 4]
            nx, ny = y1 - y2, x2 - x1
            norm = math.hypot(nx, ny)
            nx, ny = nx / norm, ny / norm
            a = [nx * x + ny * y for x, y in pa]
            b = [nx * x + ny * y for x, y in pb]
            pen = min(max(a), max(b)) - max(min(a), min(b))
            if pen <= TOL:
                return None
            best = min(best, pen)
    return best


def audit(fig):
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    items = _items(fig)
    boxes = []
    for a, role, ax in items:
        bb = a.get_window_extent(renderer)
        boxes.append((a, role, ax, bb, _corners(a, renderer)))
    overlaps = []
    for i in range(len(boxes)):
        a, ra, axa, ba, ca = boxes[i]
        for j in range(i + 1, len(boxes)):
            b, rb, axb, bb, cb = boxes[j]
            dx = min(ba.x1, bb.x1) - max(ba.x0, bb.x0)
            dy = min(ba.y1, bb.y1) - max(ba.y0, bb.y0)
            if dx <= TOL or dy <= TOL:
                continue
            pen = _penetration(ca, cb)
            if pen is not None:
                overlaps.append({'a': a, 'b': b, 'ra': ra, 'rb': rb,
                                 'ax': axa if axa is axb else None,
                                 'dx': round(pen, 1), 'dy': round(pen, 1)})
    return overlaps


def _legend_of(ax):
    """Axes legend, or the figure-level legend this guard parked below the plot."""
    leg = ax.get_legend()
    if leg is not None:
        return leg
    for fig_leg in ax.figure.legends:
        if getattr(fig_leg, '_breaseek_ax', None) is ax:
            return fig_leg
    return None


def _legend_plot_clashes(fig):
    """Legend box covering its axes' plot area (text-on-graphics, not text-on-text)."""
    renderer = fig.canvas.get_renderer()
    out = []
    for ax in fig.axes:
        leg = _legend_of(ax)
        if leg is None or not leg.get_visible():
            continue
        lb = leg.get_window_extent(renderer)
        ab = ax.get_window_extent(renderer)
        dx = min(lb.x1, ab.x1) - max(lb.x0, ab.x0)
        dy = min(lb.y1, ab.y1) - max(lb.y0, ab.y0)
        if dx > TOL and dy > TOL:
            out.append(ax)
    return out


def _describe(o):
    return {'a_role': o['ra'], 'b_role': o['rb'],
            'a': o['a'].get_text().replace('\n', ' ')[:40],
            'b': o['b'].get_text().replace('\n', ' ')[:40],
            'overlap_px': [o['dx'], o['dy']]}


def _wrap_ticks(ax, which, columns):
    # Categorical axes regenerate tick text from their formatter on every draw,
    # so wrapped labels must be installed as a fixed formatter, not set_text.
    axis = ax.xaxis if which == 'x' else ax.yaxis
    texts = [label.get_text() for label in axis.get_ticklabels()]
    wrapped = [wrap_label(t.replace('\n', ''), columns) if t.strip() else t for t in texts]
    if wrapped == texts:
        return False
    ticks = axis.get_ticklocs()
    if len(ticks) != len(wrapped):
        return False
    if which == 'x':
        ax.set_xticks(ticks, wrapped)
    else:
        ax.set_yticks(ticks, wrapped)
    return True


def _rotate_ticks(axis, angle, fig=None):
    for label in axis.get_ticklabels():
        label.set_rotation(angle)
        label.set_rotation_mode('anchor')
        label.set_ha('right')
    # No extra labelpad: tight_layout already clears the rotated tick bboxes;
    # adding pad here double-counts and opens a blank band above the xlabel.


def _shrink(artist, floor_pt):
    size = artist.get_fontsize()
    if size > floor_pt:
        artist.set_fontsize(max(floor_pt, size - 1.5))
        return True
    return False


def _legend_rebuild(ax, fontsize=None, ncol=None, wrap=None, anchor=None, fig_transform=False):
    leg = _legend_of(ax)
    if leg is None:
        return False
    handles = list(leg.legend_handles)
    labels = [t.get_text() for t in leg.get_texts()]
    title = leg.get_title().get_text()
    if wrap:
        labels = [wrap_label(t.replace('\n', ''), wrap) for t in labels]
    kw = {}
    if fontsize:
        kw['fontsize'] = fontsize
    if ncol:
        kw['ncol'] = ncol
    if anchor is not None:
        kw['loc'] = 'upper center'
        kw['bbox_to_anchor'] = anchor
        if fig_transform:
            kw['bbox_transform'] = ax.figure.transFigure
    leg.remove()
    if fig_transform:
        # Figure-level legend: tight_layout only measures axes, so a parked
        # legend neither squeezes the plot nor chases its own anchor, while
        # savefig's tight bbox still includes it.
        new_leg = ax.figure.legend(handles, labels, title=title or None, **kw)
        new_leg._breaseek_ax = ax
    else:
        new_leg = ax.legend(handles, labels, title=title or None, **kw)
    return True


def _legend_below(fig, ax, fonts, stack_px, rect):
    """Pin the legend to a figure-coordinate slot below the plot and grow the
    figure by the legend's height. Reserving space inside a fixed figure squeezes
    the axes until tight_layout gives up; axes-fraction anchors chase their own
    tail because tight_layout moves the axes with the legend."""
    _legend_rebuild(ax, fontsize=fonts.note, ncol=max(1, len(_legend_of(ax).get_texts())),
                    anchor=(0.5, 0.5), fig_transform=True)
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    fig_w = fig.get_window_extent(renderer).width
    leg_w = _legend_of(ax).get_window_extent(renderer).width
    ncol = max(1, len(_legend_of(ax).get_texts()))
    # One full-width row preferred; drop columns only when the row overflows.
    while leg_w > 0.95 * fig_w and ncol > 1:
        ncol -= 1
        _legend_rebuild(ax, fontsize=fonts.note, ncol=ncol, anchor=(0.5, 0.5), fig_transform=True)
        fig.canvas.draw()
        leg_w = _legend_of(ax).get_window_extent(renderer).width
    if leg_w > 0.95 * fig_w:
        _legend_rebuild(ax, fontsize=fonts.note, wrap=16, ncol=1, anchor=(0.5, 0.5), fig_transform=True)
        fig.canvas.draw()
    leg_h = _legend_of(ax).get_window_extent(renderer).height
    fig_h = fig.get_figheight() * fig.dpi
    axes_block = fig_h * (1 - rect[1])
    top = stack_px + 8 + leg_h
    bottom = top + 30
    new_h = bottom + axes_block
    fig.set_size_inches(fig.get_figwidth(), new_h / fig.dpi)
    leg = _legend_of(ax)
    leg._breaseek_base = stack_px
    leg.set_bbox_to_anchor((0.5, top / new_h), transform=fig.transFigure)
    return (0, bottom / new_h, 1, 1), top


def _pie_fix(ax, fonts):
    """Small-slice labels collide: move names to a legend, drop tiny-slice pct."""
    wedges = [p for p in ax.patches if hasattr(p, 'theta1')]
    if not wedges:
        return []
    total = sum(w.theta2 - w.theta1 for w in wedges)
    actions = []
    labels, kept = [], []
    for text in list(ax.texts):
        content = text.get_text()
        if '%' in content:
            x, y = text.get_position()
            angle = math.degrees(math.atan2(y, x)) % 360
            wedge = None
            for w in wedges:
                a1 = w.theta1 % 360
                a2 = a1 + (w.theta2 - w.theta1)
                if a1 <= angle <= a2 or a1 <= angle + 360 <= a2:
                    wedge = w
                    break
            frac = (wedge.theta2 - wedge.theta1) / total if wedge else 1
            if frac < 0.05:
                text.remove()
                actions.append('pie: removed pct label of a <5% slice')
            else:
                kept.append(text)
        else:
            labels.append(content)
            text.remove()
    if labels:
        ax.legend(wedges, labels, loc='upper center', bbox_to_anchor=(0.5, -0.04),
                  ncol=2, fontsize=fonts.note)
        actions.append('pie: slice names moved to a legend below the pie')
    return actions


def _annotation_fix(ax, fonts, kind, data):
    """Heatmap cell annotations: shrink to the cell, drop what cannot fit."""
    actions = []
    renderer = ax.figure.canvas.get_renderer()
    n = len(data.get('labels', [])) or 1
    box = ax.get_window_extent(renderer)
    cell_w, cell_h = box.width / n, box.height / n
    for text in list(ax.texts):
        ext = text.get_window_extent(renderer)
        scale = min(1.0, (cell_w * 0.9) / max(1, ext.width), (cell_h * 0.9) / max(1, ext.height))
        if scale < 1.0:
            size = text.get_fontsize() * scale
            if size < 6:
                text.remove()
                actions.append('heatmap: dropped a cell annotation that cannot fit at >=6pt')
            else:
                text.set_fontsize(size)
                actions.append(f'heatmap: annotation shrunk to {size:.1f}pt to fit its cell')
    return actions


def enforce(fig, kind, data, fonts, max_rounds=6, rect=None):
    cat_x = kind in ('bar', 'waterfall', 'grouped_bar', 'stacked_bar', 'box', 'violin', 'heatmap')
    cat_y = kind in ('barh', 'forest', 'gantt', 'heatmap')
    state = {'x_combo': False, 'x_rot': 0, 'x_shrink': False, 'y_wrap': False,
             'y_shrink': False, 'legend': 0, 'legend_place': 0, 'pie': False,
             'ann': False, 'num': 0, 'pad': 0, 'text_shrink': 0,
             'title_wrap': False, 'cross': 0}
    actions = []
    residual = []
    pads = {}
    footer_px = (rect[1] if rect else 0.0) * fig.get_figheight() * fig.dpi
    stack_px = footer_px
    parked = None
    fig.canvas.draw()
    axes_h0 = max((ax.get_window_extent(fig.canvas.get_renderer()).height for ax in fig.axes), default=0.0)
    for round_index in range(max_rounds):
        overlaps = audit(fig)
        clashes = _legend_plot_clashes(fig)
        if not overlaps and not clashes:
            residual = []
            break
        residual = [_describe(o) for o in overlaps]
        changed = False
        cats = set()
        if clashes:
            cats.add('legend_place')
        for o in overlaps:
            roles = {o['ra'], o['rb']}
            if o['ax'] is None and roles <= {'xtick', 'ytick', 'title'}:
                cats.add('cross')
            elif roles == {'xtick'}:
                cats.add('xtick')
            elif roles == {'ytick'}:
                cats.add('ytick')
            elif roles & {'xlabel', 'ylabel'} and roles & {'xtick', 'ytick'}:
                cats.add('pad')
            elif 'legend' in roles:
                cats.add('legend')
            elif 'title' in roles:
                cats.add('title')
            elif roles == {'text'}:
                cats.add('text')
            else:
                cats.add('other')
        for cat in sorted(cats):
            if cat == 'xtick':
                axes = {o['ax'] for o in overlaps if {o['ra'], o['rb']} == {'xtick'} and o['ax'] is not None}
                for ax in axes:
                    if not cat_x:
                        state['num'] += 1
                        if state['num'] == 1:
                            ax.xaxis.set_major_locator(MaxNLocator(nbins=3, min_n_ticks=2))
                            actions.append('numeric x ticks reduced to 3')
                        elif state['x_rot'] == 0:
                            _rotate_ticks(ax.xaxis, 30, fig)
                            state['x_rot'] = 30
                            actions.append('numeric x tick labels rotated 30 degrees')
                        elif _shrink_all(ax.xaxis.get_ticklabels(), fonts.note):
                            actions.append('numeric x tick font reduced')
                        else:
                            continue
                        changed = True
                        continue
                    # Tilt first: rotation keeps long labels readable in narrow
                    # slots. Long labels (>10 CJK chars) wrap into 2-3 lines and
                    # tilt together so the rotated band stays short; extreme
                    # single lines would demand a tall canvas.
                    if state['x_rot'] == 0 and not state['x_combo']:
                        texts = [lb.get_text() for lb in ax.xaxis.get_ticklabels() if lb.get_text().strip()]
                        maxu = max((display_width(t) for t in texts), default=0)
                        if maxu > 20:
                            cols = max(12, math.ceil(maxu / 3))
                            state['x_combo'] = True
                            if _wrap_ticks(ax, 'x', cols):
                                _rotate_ticks(ax.xaxis, 30, fig)
                                state['x_rot'] = 30
                                actions.append(f'extreme x labels wrapped to {cols} half-width columns and rotated 30 degrees')
                                changed = True
                                continue
                        _rotate_ticks(ax.xaxis, 30, fig)
                        state['x_rot'] = 30
                        actions.append('x tick labels rotated 30 degrees')
                        changed = True
                    elif state['x_rot'] == 30:
                        _rotate_ticks(ax.xaxis, 45, fig)
                        state['x_rot'] = 45
                        actions.append('x tick labels rotated 45 degrees')
                        changed = True
                    elif state['x_rot'] == 45:
                        _rotate_ticks(ax.xaxis, 90, fig)
                        state['x_rot'] = 90
                        actions.append('x tick labels rotated 90 degrees')
                        changed = True
                    elif not state['x_shrink']:
                        for label in ax.xaxis.get_ticklabels():
                            _shrink(label, fonts.note)
                        state['x_shrink'] = True
                        actions.append('x tick font reduced one step')
                        changed = True
            elif cat == 'ytick':
                axes = {o['ax'] for o in overlaps if {o['ra'], o['rb']} == {'ytick'} and o['ax'] is not None}
                for ax in axes:
                    if cat_y and not state['y_wrap']:
                        cols = max(6, int(fig.get_figwidth() * 72 * 0.28 / (fonts.tick / 2)))
                        state['y_wrap'] = True
                        if _wrap_ticks(ax, 'y', cols):
                            actions.append(f'y tick labels wrapped to {cols} half-width columns')
                            changed = True
                    elif not state['y_shrink']:
                        if _shrink_all(ax.yaxis.get_ticklabels(), fonts.note):
                            state['y_shrink'] = True
                            actions.append('y tick font reduced one step')
                            changed = True
                    elif cat_y:
                        cols = max(4, int(fig.get_figwidth() * 72 * 0.18 / (fonts.tick / 2)))
                        if _wrap_ticks(ax, 'y', cols):
                            actions.append('y tick labels wrapped tighter')
                            changed = True
                    else:
                        ax.yaxis.set_major_locator(MaxNLocator(nbins=3, min_n_ticks=2))
                        actions.append('numeric y ticks reduced to 3')
                        changed = True
            elif cat == 'cross':
                state['cross'] += 1
                pads['w_pad'] = 0.2 * state['cross']
                pads['h_pad'] = 0.2 * state['cross']
                for ax in {o['a'].axes for o in overlaps if o['ra'] in ('xtick', 'ytick')} | {o['b'].axes for o in overlaps if o['rb'] in ('xtick', 'ytick')}:
                    if ax is None:
                        continue
                    ax.xaxis.set_major_locator(MaxNLocator(nbins=3, min_n_ticks=2))
                    ax.yaxis.set_major_locator(MaxNLocator(nbins=3, min_n_ticks=2))
                actions.append('panel spacing increased and panel ticks thinned')
                changed = True
            elif cat == 'pad':
                for ax in {o['ax'] for o in overlaps if o['ax'] is not None}:
                    ax.xaxis.labelpad += 10
                    ax.yaxis.labelpad += 10
                state['pad'] += 1
                actions.append('axis label padding increased')
                changed = True
            elif cat == 'legend':
                axes = {o['ax'] for o in overlaps if o['ax'] is not None and (o['ra'] == 'legend' or o['rb'] == 'legend')}
                for ax in axes:
                    if state['legend_place'] == 0 and state['legend'] == 0 and ax.get_legend() is not None:
                        state['legend'] = 1
                        if _legend_rebuild(ax, fontsize=fonts.note, wrap=16):
                            actions.append('legend labels wrapped and font reduced')
                            changed = True
                    else:
                        state['legend_place'] += 1
                        rect, stack_px = _legend_below(fig, ax, fonts, stack_px, rect or (0, 0, 1, 1))
                        parked = ax
                        actions.append('legend moved below the plot with reserved space')
                        changed = True
            elif cat == 'legend_place':
                for ax in clashes:
                    state['legend_place'] += 1
                    rect, stack_px = _legend_below(fig, ax, fonts, stack_px, rect or (0, 0, 1, 1))
                    parked = ax
                    actions.append('legend moved below the plot (was covering the axes)')
                    changed = True
            elif cat == 'title':
                if not state['title_wrap']:
                    for ax in fig.axes:
                        text = ax.get_title()
                        if text:
                            cols = max(8, int(ax.get_window_extent(fig.canvas.get_renderer()).width / (fonts.title / 2 * fig.dpi / 72) * 0.9))
                            wrapped = wrap_label(text.replace('\n', ''), cols)
                            if wrapped != text:
                                ax.set_title(wrapped)
                                changed = True
                    state['title_wrap'] = True
                    if changed:
                        actions.append('axes titles wrapped to panel width')
                else:
                    cats.discard('title')
            elif cat == 'text':
                if kind in ('pie', 'donut') and not state['pie']:
                    for ax in fig.axes:
                        actions.extend(_pie_fix(ax, fonts))
                    state['pie'] = True
                    changed = True
                elif kind == 'heatmap':
                    # Cell size changes as other repairs reflow the layout, so
                    # annotations are re-fitted every round until they fit.
                    for ax in fig.axes:
                        actions.extend(_annotation_fix(ax, fonts, kind, data))
                    state['ann'] = True
                    changed = True
                else:
                    state['text_shrink'] += 1
                    shrunk = False
                    for o in overlaps:
                        if o['ra'] == 'text' and o['rb'] == 'text':
                            shrunk |= _shrink(o['a'], fonts.note * 0.8)
                            shrunk |= _shrink(o['b'], fonts.note * 0.8)
                    if shrunk:
                        actions.append('free text annotations reduced one step')
                        changed = True
            else:
                for o in overlaps:
                    if _shrink(o['a'], fonts.note * 0.8) | _shrink(o['b'], fonts.note * 0.8):
                        changed = True
                if changed:
                    actions.append('misc overlapping text reduced one step')
        if not changed:
            break
        fig.tight_layout(rect=rect, **pads)
    # Repairs (tilt, wrapped titles, legends) demand vertical space; grow the
    # canvas by the deficit instead of letting tight_layout squeeze the plot.
    axes_h1 = max((ax.get_window_extent(fig.canvas.get_renderer()).height for ax in fig.axes), default=0.0)
    if axes_h0 and axes_h1 < 0.98 * axes_h0:
        fig.set_size_inches(fig.get_figwidth(), fig.get_figheight() + (axes_h0 - axes_h1) / fig.dpi)
        if parked is not None:
            # Re-pin at the final height: fractions frozen at the pre-grow
            # height would leave a blank band between xlabel and legend.
            fig.canvas.draw()
            new_h = fig.get_figheight() * fig.dpi
            leg = _legend_of(parked)
            leg_h = leg.get_window_extent(fig.canvas.get_renderer()).height
            top = getattr(leg, '_breaseek_base', 0) + 8 + leg_h
            rect = (0, (top + 30) / new_h, 1, 1)
            leg.set_bbox_to_anchor((0.5, top / new_h), transform=fig.transFigure)
        fig.tight_layout(rect=rect, **pads)
    # Report the state actually saved, not the state before the last repair.
    residual = [_describe(o) for o in audit(fig)]
    return {'rounds': round_index + 1, 'actions': actions, 'residual': residual}


def _shrink_all(labels, floor_pt):
    changed = False
    for label in labels:
        changed |= _shrink(label, floor_pt)
    return changed