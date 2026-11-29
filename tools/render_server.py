"""Headless JSON-lines chart worker. stdout is reserved for protocol responses."""
import os
import sys
sys.dont_write_bytecode = True
import json
import io
import time
import subprocess
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault('MPLCONFIGDIR', str(ROOT.parent / '_logs' / 'mplcache'))
Path(os.environ['MPLCONFIGDIR']).mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(ROOT / 'vendor' / 'nature-figure-craft'))
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.colors import LinearSegmentedColormap
from matplotlib.text import Text
from matplotlib.ticker import AutoLocator, MaxNLocator
import nature_style as S
import nature_panels as P
import nature_quadrant as Q
import nature_map as M
import cartopy
import cartopy.crs as ccrs
import scipy.stats
import sklearn.mixture
import geopandas
from sequence import sequence
from chart_style import typography, wrap_label

if os.environ.get('CARTOPY_DATA_DIR'):
    cartopy.config['data_dir'] = Path(os.environ['CARTOPY_DATA_DIR'])

TEXTS = {
    'zh': {'Count': '数量', 'Total': '合计', 'Other': '其他', 'SD': '标准差',
           'SE': '标准误', 'CI': '置信区间', 'Estimated': '估算', 'Measured': '实测',
           'Value': '数值', 'X': '横轴', 'Y': '纵轴', 'legend': '图例',
           'illustrative': '数据为示意', 'USD kW': '（美元/千瓦）',
           'n': 'n = ', 'r2': 'R² = ', 'p': 'P < '},
    'en': {'Count': 'Count', 'Total': 'Total', 'Other': 'Other', 'SD': 'SD',
           'SE': 'SE', 'CI': 'CI', 'Estimated': 'Estimated', 'Measured': 'Measured',
           'Value': 'Value', 'X': 'X', 'Y': 'Y', 'legend': 'Legend',
           'illustrative': 'Illustrative data', 'USD kW': '(USD kW$^{-1}$)',
           'n': 'n = ', 'r2': 'R² = ', 'p': 'P < '},
}
CMAP = LinearSegmentedColormap.from_list('nature_sequence', ['white', S.ACADEMIC[3]])
DIVERGING = S.diverging_cmap()
def setup(lang, aspect=.62):
    fonts = typography(lang)
    spec = S.panel(placed_mm=180, aspect=aspect, body_pt=fonts.body)
    S.apply_style(spec, body=fonts.body, tick=fonts.tick, label=fonts.body)
    font = fonts.font
    plt.rcParams.update({'font.sans-serif': [font], 'axes.unicode_minus': False,
                         'axes.titlesize': fonts.title, 'legend.frameon': False,
                         'font.weight': 'bold', 'axes.labelweight': 'bold', 'axes.titleweight': 'bold',
                         'figure.facecolor': 'white', 'axes.facecolor': 'white'})
    return spec


def paired(d, *names):
    arrays = [np.asarray(d[k], dtype=float) for k in names]
    if any(a.ndim != 1 or not np.isfinite(a).all() or len(a) == 0 for a in arrays):
        raise ValueError('numeric arrays must be nonempty, finite and one-dimensional')
    if len({len(a) for a in arrays}) != 1:
        raise ValueError('data arrays must have equal lengths')
    return arrays


def categories(d, key='values'):
    values = np.asarray(d[key], dtype=float)
    if len(d['labels']) != len(values):
        raise ValueError('labels and values must have equal lengths')
    return values


def graph_png(kind, data, lang):
    fonts = typography(lang)
    nodes = data['nodes']
    ids = [n['id'] for n in nodes]
    if len(set(ids)) != len(ids):
        raise ValueError('node ids must be unique')
    # No caller-authored DOT or attributes: strings are quoted, ids generated.
    quote = lambda s: json.dumps(str(s), ensure_ascii=False)
    lookup = {n: f'n{i}' for i, n in enumerate(ids)}
    font = fonts.font + ' Bold'
    direction = data.get('direction', 'TB' if kind in ('architecture', 'tree') else 'LR')
    lines = ['digraph G {', f'graph [rankdir={direction},bgcolor="white",dpi=160,nodesep=.3,ranksep=.3];',
             f'node [shape=box,style="rounded,filled",fontname={quote(font)},fontsize={fonts.body},'
             f'fillcolor={quote(S.GREY["fill"])},color={quote(S.ACADEMIC[3])},fontcolor={quote(S.GREY["text"])},penwidth=.8,margin=".16,.09"];',
             f'edge [fontname={quote(font)},fontsize={fonts.tick},color={quote(S.GREY["line"])},fontcolor={quote(S.GREY["text"])},penwidth=.8,arrowsize=.7];']
    groups = {}
    for n in nodes:
        shape = {'decision': 'diamond', 'start': 'ellipse', 'end': 'doublecircle' if kind == 'state_machine' else 'box'}.get(n.get('kind'), 'box')
        if kind == 'state_machine' and n.get('kind') not in ('start', 'end'):
            shape = 'ellipse'
        declaration = f'{lookup[n["id"]]} [label={quote(wrap_label(n["label"], fonts.columns))},shape={shape}];'
        if n.get('group'):
            groups.setdefault(n['group'], []).append(declaration)
        else:
            lines.append(declaration)
    for i, (group, declarations) in enumerate(groups.items()):
        lines.append(f'subgraph cluster_{i} {{ label={quote(wrap_label(group, fonts.columns))}; fontname={quote(font)}; fontsize={fonts.body}; color={quote(S.GREY["line"])}; ' + ' '.join(declarations) + '}')
    for e in data['edges']:
        if e['from'] not in lookup or e['to'] not in lookup:
            raise ValueError('edge endpoints must name existing nodes')
        lines.append(f'{lookup[e["from"]]} -> {lookup[e["to"]]} [label={quote(wrap_label(e.get("label", ""), fonts.columns - 4))},style={"dashed" if e.get("dashed") else "solid"}];')
    lines.append('}')
    candidates = [os.environ.get('BREASEEK_DOT'),
                  str(Path(os.environ.get('LOCALAPPDATA', '')) / 'BreaSeek/graphviz/bin/dot.exe'),
                  str(ROOT.parent / '_logs/gv/graphviz/bin/dot.exe')]
    dot = next((p for p in candidates if p and Path(p).is_absolute() and Path(p).is_file()), None)
    if not dot:
        dot = shutil.which('dot')
    if not dot:
        raise ValueError('Graphviz missing; set BREASEEK_DOT to an absolute dot executable path')
    result = subprocess.run([dot, '-Tpng'], input='\n'.join(lines).encode('utf-8'),
                            capture_output=True, timeout=15,
                            creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    if result.returncode or not result.stdout.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError('Graphviz: ' + result.stderr.decode('utf-8', 'replace')[:500])
    return plt.imread(io.BytesIO(result.stdout), format='png')


def render(spec, output):
    started = time.perf_counter()
    kind, d = spec['type'], spec['data']
    lang = spec.get('lang', 'zh')
    fonts = typography(lang)
    texts = TEXTS[lang]
    aspect = max(.62, min(2.5, .18 * (len(d.get('messages', [])) + 2))) if kind == 'sequence' else .62
    p = setup(lang, aspect)
    note = ''
    fig = None
    try:
        if kind in ('map_points', 'map_density', 'choropleth'):
            if d.get('extent'):
                west, east, south, north = d['extent']
                if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
                    raise ValueError('extent must be west < east, south < north within geographic bounds')
            M.use_basemap('published_linework')
            fig, ax = M.map_axes(spec=p, extent=d.get('extent'), resolution='110m', grid=False, frame=False)
            if kind == 'choropleth':
                import geopandas as gpd
                from shapely.geometry import Polygon
                for feature in d['features']:
                    coords = feature['coordinates']
                    if len(coords) < 4 or any(not -180 <= x <= 180 or not -90 <= y <= 90 for x, y in coords):
                        raise ValueError('invalid polygon coordinates')
                    if not Polygon(coords).is_valid:
                        raise ValueError('invalid polygon geometry')
                frame = gpd.GeoDataFrame([{'value': f['value'], 'geometry': Polygon(f['coordinates'])} for f in d['features']], crs='EPSG:4326')
                mark = M.choropleth(ax, frame, 'value', spec=p, cmap=CMAP, missing_color=S.GREY['fill'])
            else:
                lon, lat, values = paired(d, 'lon', 'lat', 'values')
                if np.any(abs(lon) > 180) or np.any(abs(lat) > 90):
                    raise ValueError('longitude/latitude out of range')
                if kind == 'map_points':
                    mark = M.value_points(ax, lon, lat, values, spec=p, cmap=CMAP)
                else:
                    if np.any(values < 0):
                        raise ValueError('density weights cannot be negative')
                    mark = M.density_field(ax, lon, lat, values=values, spec=p, cmap=CMAP)
            M.graticule(ax, spec=p, labels=False)
            M.add_colorbar(fig, ax, mark, spec.get('ylabel', texts['Value']), spec=p)
        else:
            fig, ax = plt.subplots(figsize=p.figsize)
            if kind in ('flow', 'decision', 'architecture', 'state_machine', 'dependency', 'tree'):
                img = graph_png(kind, d, lang)
                # Canvas aspect follows the layout; avoid large blank bands.
                fig.set_size_inches(max(3.5, img.shape[1] / 160 + .6), max(2.5, img.shape[0] / 160 + 1))
                ax.imshow(img); ax.axis('off')
            elif kind == 'sequence':
                sequence(ax, d, lang=lang)
            elif kind in ('bar', 'barh', 'waterfall', 'pie', 'donut'):
                v = categories(d)
                if kind in ('pie', 'donut'):
                    if np.any(v < 0) or v.sum() <= 0:
                        raise ValueError('pie values must be nonnegative with positive total')
                    ax.pie(v, labels=d['labels'], colors=S.ACADEMIC, autopct='%1.0f%%',
                           textprops={'fontsize': fonts.tick},
                           wedgeprops={'width': .4} if kind == 'donut' else {})
                elif kind == 'barh':
                    ax.barh(d['labels'], v, color=S.ACADEMIC[3]); ax.invert_yaxis()
                elif kind == 'waterfall':
                    base = np.r_[0, np.cumsum(v)[:-1]]
                    ax.bar(d['labels'], v, bottom=base,
                           color=[S.COLOR_REAL if x >= 0 else S.COLOR_SIM for x in v])
                    S.reference_line(ax, 'zero')
                else:
                    ax.bar(d['labels'], v, color=S.ACADEMIC[3])
            elif kind in ('grouped_bar', 'stacked_bar'):
                series = d['series']
                values = np.asarray([s['values'] for s in series], dtype=float).T
                if values.shape[0] != len(d['labels']):
                    raise ValueError('series lengths must match labels')
                x = np.arange(len(d['labels']))
                colors = [S.COLOR_SIM if s['label'] in ('Estimated', '估算') else
                          S.COLOR_REAL if s['label'] in ('Measured', '实测') else
                          S.ACADEMIC[i % 6] for i, s in enumerate(series)]
                kw = dict(spec=p, colors=colors, labels=[s['label'] for s in series])
                if kind == 'grouped_bar':
                    P.grouped_bars(ax, x, values, **kw)
                else:
                    P.stacked_bars(ax, x, values, total_color=S.GREY['dark'], **kw)
                    # The upstream total label is fixed English, so only its generated artist is localized.
                    for line in ax.lines:
                        if str(line.get_label()).lower() == 'total':
                            line.set_label(texts['Total'])
                ax.set_xticks(x, d['labels']); ax.legend(title=spec.get('legend_title'))
            elif kind in ('box', 'violin'):
                if len(d['labels']) != len(d['groups']) or any(len(g) < 2 for g in d['groups']):
                    raise ValueError('groups require matching labels and at least two samples')
                if kind == 'violin':
                    P.violin_box(ax, d['groups'], labels=d['labels'], spec=p, colors=S.ACADEMIC, show_n=True, edge=S.GREY['dark'])
                else:
                    result = ax.boxplot(d['groups'], tick_labels=d['labels'], patch_artist=True)
                    for i, box in enumerate(result['boxes']):
                        box.set_facecolor(S.ACADEMIC[i % len(S.ACADEMIC)])
            elif kind == 'forest':
                est, lo, hi = paired(d, 'estimate', 'lo', 'hi')
                if len(est) != len(d['labels']) or np.any(lo > est) or np.any(est > hi):
                    raise ValueError('forest requires lo <= estimate <= hi and matching labels')
                P.forest(ax, d['labels'], est, lo, hi, spec=p, reference=d.get('reference', 0),
                         color_excl=S.COLOR_SIM, color_incl=S.COLOR_REAL)
                # forest's native reference is solid; the chat contract uses dashed.
                for line in ax.lines:
                    if len(line.get_xdata()) == 2 and np.all(np.asarray(line.get_xdata()) == d.get('reference', 0)):
                        line.set_linestyle('--'); line.set_color(S.COLOR_BASELINE)
            elif kind == 'heatmap':
                m = np.asarray(d['matrix'], dtype=float)
                if m.shape != (len(d['labels']), len(d['labels'])):
                    raise ValueError('heatmap requires square matrix matching labels')
                mark = P.matrix_panel(ax, m, labels=d['labels'], spec=p, cmap=DIVERGING, annotate=True)
                fig.colorbar(mark, ax=ax, label=spec.get('ylabel', texts['Value']))
            elif kind == 'gantt':
                for i, task in enumerate(d['tasks']):
                    if task['end'] < task['start']:
                        raise ValueError('task end precedes start')
                    ax.barh(i, task['end'] - task['start'], left=task['start'], color=S.ACADEMIC[i % 6])
                ax.set_yticks(range(len(d['tasks'])), [t['label'] for t in d['tasks']]); ax.invert_yaxis()
            elif kind == 'small_multiples':
                fig.delaxes(ax)
                columns = d.get('columns', 2)
                axes, _ = P.ragged_grid(fig, len(d['panels']), columns)
                for a, sub in zip(np.ravel(axes), d['panels']):
                    x, y = paired(sub, 'x', 'y')
                    a.plot(x, y, color=S.ACADEMIC[3]); a.set_title(sub['title'])
                    S.clean_axes(a)
                P.tidy_grid(axes, columns, xlabel=spec.get('xlabel'), ylabel=spec.get('ylabel'))
                ax = np.ravel(axes)[0]
            else:
                x, y = paired(d, 'x', 'y')
                if kind in ('line', 'area', 'state_bands'):
                    if np.any(np.diff(x) <= 0):
                        raise ValueError('time/trend x values must be strictly increasing')
                    ax.plot(x, y, color=S.ACADEMIC[3])
                    if kind == 'area':
                        ax.fill_between(x, y, color=S.ACADEMIC[3], alpha=.25)
                    if kind == 'state_bands':
                        if len(d['states']) != len(x):
                            raise ValueError('states must match x length')
                        states = np.asarray(d['states'])
                        for i, state in enumerate(dict.fromkeys(d['states'])):
                            P.state_bands(ax, P.runs(states == state, index=x), color=S.ACADEMIC[i % 6], label=state)
                        ax.legend(title=spec.get('legend_title'))
                elif kind == 'fit':
                    if len(x) < 3 or np.ptp(x) == 0:
                        raise ValueError('fit needs at least 3 samples and varying x')
                    P.fit_line(ax, x, y, spec=p, band=S.COLOR_SIM, color=S.COLOR_SIM, point_color=S.COLOR_REAL)
                    note = texts['CI'] + ' 95%'
                elif kind == 'density':
                    if len(x) < 3:
                        raise ValueError('density needs at least 3 samples')
                    mark, _, _ = P.density_field(ax, x, y, spec=p, cmap=CMAP, clip=None)
                    fig.colorbar(mark, ax=ax, label=texts['Count'])
                elif kind == 'bubble':
                    _, _, size = paired(d, 'x', 'y', 'size')
                    if np.any(size < 0):
                        raise ValueError('bubble sizes cannot be negative')
                    Q.bubble_scatter(ax, x, y, size=size, color=S.ACADEMIC[3], spec=p)
                elif kind in ('scatter', 'quadrant', 'marginal', 'inset'):
                    ax.scatter(x, y, color=S.ACADEMIC[3], s=18, zorder=4)
                    if kind == 'quadrant':
                        if len(set(d['names'])) != 4:
                            raise ValueError('quadrant names must be unique')
                        xs, ys = d.get('x_split', float(np.median(x))), d.get('y_split', float(np.median(y)))
                        ax.margins(.15); ax.autoscale_view()
                        part = Q.quadrants(xs, ys, names=d['names'], colors=list(S.REGION_FILL.values()))
                        Q.region_background(ax, part, xlim=ax.get_xlim(), ylim=ax.get_ylim())
                        Q.divider(ax, x=xs, y=ys, spec=p)
                        for name, xx, yy in zip(d['names'], [.03, .97, .03, .97], [.97, .97, .03, .03]):
                            ax.text(xx, yy, name, transform=ax.transAxes, fontsize=fonts.tick,
                                    ha='right' if xx > .5 else 'left', va='top' if yy > .5 else 'bottom')
                        if 'x_split' not in d or 'y_split' not in d:
                            alternatives = [(float(np.percentile(x, q)), float(np.percentile(y, q))) for q in (45, 50, 55)]
                            recount = Q.sensitivity(lambda a, b: Q.quadrants(a, b, names=d['names'], colors=list(S.REGION_FILL.values())), x, y, alternatives,
                                                    labels=['p45', 'p50', 'p55'])
                            note = json.dumps({'splits': [xs, ys], 'sensitivity': recount}, ensure_ascii=False, default=str)
                    elif kind == 'marginal':
                        top, right = Q.marginal_axes(ax)
                        Q.marginal_dist(top, x, color=S.ACADEMIC[3], fill=S.SEQ_BLUE[0]); Q.marginal_dist(right, y, orient='y', color=S.ACADEMIC[3], fill=S.SEQ_BLUE[0])
                        top.set_ylabel(texts['Count']); right.set_xlabel(texts['Count'])
                    elif kind == 'inset':
                        if d['xlim'][0] >= d['xlim'][1] or d['ylim'][0] >= d['ylim'][1]:
                            raise ValueError('inset limits must increase')
                        zoom = Q.zoom_inset(ax, [.55, .55, .4, .4], xlim=d['xlim'], ylim=d['ylim'], spec=p, frame_color=S.GREY['dark'])
                        zoom.scatter(x, y, color=S.ACADEMIC[3], s=10)
                else:
                    raise ValueError('unknown chart type: ' + kind)
            if kind not in ('pie', 'donut', 'sequence', 'flow', 'decision', 'architecture', 'state_machine', 'dependency', 'tree', 'small_multiples'):
                grid_axis = 'x' if kind in ('barh', 'forest', 'gantt') else 'y'
                S.clean_axes(ax, grid_axis=None if kind == 'heatmap' else grid_axis, box=kind == 'heatmap')
                ax.set_xlabel(spec.get('xlabel', texts['X']), fontsize=fonts.body)
                if kind not in ('forest', 'gantt', 'barh', 'heatmap'):
                    ax.set_ylabel(spec.get('ylabel', texts['Value']), fontsize=fonts.body)
                if kind in ('bar', 'barh', 'area'):
                    S.reference_line(ax, 'vline' if kind == 'barh' else 'zero', 0)
        if spec.get('reference'):
            ref = spec['reference']; S.reference_line(ax, ref['kind'], ref.get('value', 0))
        if spec.get('title'):
            title = wrap_label(spec['title'], max(18, int(fig.get_figwidth() * 72 / fonts.title * 1.7)))
            if kind == 'small_multiples':
                fig.suptitle(title, fontsize=fonts.title, fontweight='bold')
            else:
                title_ax = top if kind == 'marginal' else ax
                title_ax.set_title(title, loc='left', fontsize=fonts.title, fontweight='bold', pad=12)
        footer = spec.get('footnote', '')
        if spec.get('illustrative'):
            footer = (footer + ' · ' if footer else '') + texts['illustrative']
        if kind == 'fit':
            footer = (footer + ' · ' if footer else '') + note
        if footer:
            footer = wrap_label(footer, min(90, max(24, int(fig.get_figwidth() * 72 / fonts.note * 1.65))))
            fig.text(.06, .01, footer, fontsize=fonts.note, color=S.GREY['text'])
        # Large labels need fewer numeric ticks, especially on short colorbars.
        for axes in fig.axes:
            colorbar = getattr(axes, '_colorbar', None)
            if colorbar is not None:
                colorbar.locator = MaxNLocator(nbins=4, min_n_ticks=3)
                colorbar.update_ticks()
                continue
            for axis in (axes.xaxis, axes.yaxis):
                if isinstance(axis.get_major_locator(), (AutoLocator, MaxNLocator)):
                    axis.set_major_locator(MaxNLocator(nbins=4, min_n_ticks=3))
        # Only normalize renderer-generated text; supplied wording is never translated.
        supplied = set()
        def collect(value):
            if isinstance(value, str): supplied.add(value)
            elif isinstance(value, dict):
                for v in value.values(): collect(v)
            elif isinstance(value, list):
                for v in value: collect(v)
        collect(spec)
        for artist in fig.findobj(Text):
            original = artist.get_text()
            if original not in supplied and original in texts:
                artist.set_text(texts[original])
            # Upstream recipes occasionally hard-code sizes; clamp to the contract.
            size = artist.get_fontsize()
            artist.set_fontsize(min((fonts.note, fonts.tick, fonts.body, fonts.title), key=lambda v: abs(size-v)))
            artist.set_fontweight('bold')
        footer_space = min(.35, (footer.count('\n') + 1) * fonts.note * 1.6 / (72 * fig.get_figheight())) if footer else 0
        fig.tight_layout(rect=(0, footer_space, 1, 1))
        fig.savefig(output, dpi=150, bbox_inches='tight', facecolor='white')
        if Path(output).read_bytes()[:8] != b'\x89PNG\r\n\x1a\n':
            raise ValueError('renderer produced invalid PNG')
        return {'path': str(Path(output).resolve()).replace('\\', '/'),
                'elapsed_ms': round((time.perf_counter() - started) * 1000, 1), 'note': note}
    finally:
        plt.close('all')


def warmup():
    setup('zh')
    fig, ax = plt.subplots(figsize=(1, 1))
    ax.text(.1, .5, '字体预热')
    fig.savefig(io.BytesIO(), format='png', dpi=60)
    plt.close(fig)


if __name__ == '__main__':
    warmup()
    if '--prewarm-maps' in sys.argv:
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            render({'type': 'map_points', 'data': {'lon': [116], 'lat': [40], 'values': [1]}}, str(Path(directory) / 'warmup.png'))
        print('Map cache ready', file=sys.stderr)
        sys.exit(0)
    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            result = render(request['spec'], request['output'])
            result['id'] = request['id']
        except Exception as error:
            result = {'id': request.get('id'), 'error': str(error)}
        print(json.dumps(result, ensure_ascii=False), flush=True)
