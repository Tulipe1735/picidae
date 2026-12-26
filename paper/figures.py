"""Vector adaptations of Chen Liu's figures4papers (daa2833).
See figure_VIGIL/plot_concept.py and figure_ImmunoStruct/plot_bars.py.
Run from paper/ with Python and Matplotlib.
"""
from pathlib import Path
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch

out = Path('figures')
out.mkdir(exist_ok=True)
plt.rcParams.update({'font.family':'DejaVu Sans', 'font.size':8,
                     'axes.spines.right':False, 'axes.spines.top':False,
                     'axes.linewidth':.6, 'pdf.fonttype':42})
blue, teal, rust, ink = '#3775BA','#08786C','#A04A23','#1C3146'

def concept(name, rows, links):
    fig, ax = plt.subplots(figsize=(7,1.49))
    fig.subplots_adjust(0,0,1,1)
    ax.set(xlim=(0,4),ylim=(0,2))
    ax.axis('off')
    for i, (heading, line, color) in enumerate(rows):
        x,y = i%4+.5, 1.5-i//4
        rect = FancyBboxPatch((x-.427,y-.38),.854,.76,boxstyle='round,pad=0.01,rounding_size=.06',
                              facecolor=color+'0D',edgecolor=color,lw=.8)
        ax.add_patch(rect)
        ax.text(x,y+.15,heading,ha='center',va='center',weight='bold',color=color)
        ax.text(x,y-.14,line,ha='center',va='center',color=ink,fontsize=7.5)
    for a,b in links:
        x,y=a%4+.5,1.5-a//4
        dx,dy=b%4-a%4,a//4-b//4
        ax.annotate('',(x+.55*dx,y+.59*dy),(x+.44*dx,y+.39*dy),
                    arrowprops=dict(arrowstyle='-|>',color=ink,lw=.9,shrinkA=0,shrinkB=0))
    fig.savefig(out/(name+'.pdf'))
    plt.close(fig)

def supporting_figures():
    concept('plan',[
     ('Expected outcome','No order sent',blue),('Oracle designer','No source access',blue),
     ('oracle.spec','No POST to /orders',blue),('Replay','Clean and faulty builds',teal),
     ('Trigger','Submit an empty form',rust),('Actor','Reads UI source',rust),
     ('bindings.json','Click the submit button',rust),('Evidence','Validation + traffic',teal)],
     [(0,1),(1,2),(2,3),(4,5),(5,6),(6,7),(3,7)])
    concept('dispatch',[
     ('Bind window','Process and window',blue),('Resolve control','Accessibility tree',blue),
     ('Unique match','Invoke control',teal),('Observe','Record resulting state',teal),
     ('Takeover monitor','Cancel pending action',rust),('No usable match','Capture target only',blue),
     ('Locate visually','Verify revision and crop',blue),('Platform dispatch','AX or local action',teal)],
     [(0,1),(1,2),(2,3),(1,5),(5,6),(6,7),(7,3)])
    fig, axes=plt.subplots(1,2,figsize=(3.35,1.79))
    fig.subplots_adjust(left=.04,right=.99,wspace=.18,bottom=.24,top=.76)
    for ax,title,values in zip(axes,['Input tokens (k)','Seconds per run'],
                              [[125.645,38.068,513.401,145.538],[8.45,2.55,10.55,3.17]]):
        bars=ax.bar([0,1,2.6,3.6],values,width=.86,color=[blue,teal]*2)
        ax.bar_label(bars,fmt='%.1f' if values[0]>100 else '%.2f',fontsize=7,padding=2)
        ax.set_xticks([.5,3.1],['8B','Terra'])
        ax.set_yticks([])
        ax.spines['left'].set_visible(False)
        ax.set_ylim(0,max(values)*1.22)
        ax.set_title(title,weight='bold',fontsize=8)
    fig.legend(bars[:2],['Closed loop','Picidae'],loc='lower center',ncol=2,frameon=False,borderaxespad=0)
    fig.savefig(out/'efficiency.pdf')
    plt.close(fig)


def architecture():
    """Figures4Papers concept layout, with a separate development loop."""
    from matplotlib.patches import Circle
    fig, ax = plt.subplots(figsize=(7.05, 4.45))
    fig.subplots_adjust(0, 0, 1, 1)
    ax.set(xlim=(0, 705), ylim=(445, 0))
    ax.axis('off')
    navy, green, copper = '#245A93', '#06675E', '#97431F'
    slate = '#445D71'

    def box(x, y, w, h, fill, edge='none', r=5, lw=.8):
        ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle=f'round,pad=0,rounding_size={r}',
                                    facecolor=fill, edgecolor=edge, lw=lw))

    def text(x, y, value, color=ink, size=7.6, bold=False, align='center'):
        ax.text(x, y, value, ha=align, va='center', fontsize=size, linespacing=1.32,
                color=color, weight='bold' if bold else 'normal')

    def flow(points, color=slate, dashed=False):
        ax.plot(*zip(*points), color=color, lw=.92, ls=(0, (3, 2)) if dashed else '-',
                solid_capstyle='butt', zorder=.8)
        ax.annotate('', points[-1], points[-2], arrowprops=dict(
            arrowstyle='-|>', color=color, lw=.92, mutation_scale=9, shrinkA=0, shrinkB=0))

    def stage(y, letter, name, note, color):
        box(4, y, 18, 18, color, r=3)
        text(13, y+9, letter, 'white', 8.2, True)
        text(30, y+9, name, color, 9, True, 'left')
        text(700, y+9, note, slate, 7.3, False, 'right')

    def node(x, y, w, title, body, color, fill='white'):
        box(x, y, w, 62, fill, color)
        text(x+w/2, y+15, title, color, 8.1, True)
        text(x+w/2, y+41, body)

    stage(3, 'A', 'Compile and revise', 'Development examples only', navy)
    node(4, 31, 128, 'Task intent', 'Outcomes and\nconstraints', navy)
    node(154, 31, 130, 'Compiler', 'Select probes and\nwrite predicates', navy)
    box(306, 31, 184, 62, '#EBF3FC', navy)
    text(398, 46, 'Versioned verifier', navy, 8.1, True)
    for i, x in enumerate([347, 398, 449]):
        box(x-15, 60, 30, 21, navy if i == 0 else 'white', navy, 3, .65)
        text(x, 70.5, f'R{i}', 'white' if i == 0 else navy, 7.8, True)
        if i:
            flow([(x-36, 70.5), (x-15, 70.5)], navy)
    node(520, 31, 181, 'Counterexamples', 'Correct misjudgments and\nrecheck labeled controls', copper, '#FFF5EC')
    flow([(132, 62), (154, 62)], navy)
    flow([(284, 62), (306, 62)], navy)
    flow([(520, 62), (490, 62)], copper, True)
    flow([(398, 93), (398, 111), (612, 111), (612, 93)], copper, True)
    box(427, 101, 156, 18, 'white')
    text(505, 110, 'Replay on development set', copper, 6.85, True)

    stage(130, 'B', 'Verify a delivery', 'Run one fixed revision per comparison', green)
    box(4, 158, 697, 121, '#ECF6F3')
    flow([(350, 93), (350, 169)], navy)
    box(356, 124, 88, 20, 'white')
    text(362, 136, 'Saved program', navy, 7, True, 'left')
    box(14, 169, 137, 98, 'white', green)
    text(82.5, 186, 'Guest snapshot', green, 8.1, True)
    # Stacked frames denote reversible VM state.
    for dx, dy in [(6, -5), (3, -2.5), (0, 0)]:
        box(63+dx, 205+dy, 33, 20, '#E1F2ED' if dx else 'white', teal, 2, .7)
    ax.plot([68, 78, 89], [220, 211, 220], color=green, lw=.8)
    ax.add_patch(Circle((88, 210), 1.8, color=teal))
    text(82.5, 246, 'Files, windows and\noriginal screen')
    box(174, 169, 316, 98, 'white', green)
    text(332, 185, 'Active probes', green, 8.1, True)
    for i, (backend, action) in enumerate([
        ('ego-browser', 'Open and refresh a local page'),
        ('Original tab', 'Reload with session state intact'),
        ('Rust + AT-SPI', 'Inspect a window or open details'),
    ]):
        y = 207 + 22*i
        ax.plot([184, 480], [y-11, y-11], color='#C6DED9', lw=.52)
        text(186, y, backend, green, 7.4, True, 'left')
        text(274, y, action, ink, 7.35, False, 'left')
    box(513, 169, 178, 98, 'white', green)
    text(602, 185, 'Oracle', green, 8.1, True)
    text(602, 211, 'Evaluate predicates on\nnamed observations')
    ax.plot([525, 679], [230, 230], color='#C6DED9', lw=.6)
    text(602, 247, 'Model judgment for\nmeaning or appearance', slate, 7.25)
    for x in (151, 490):
        flow([(x, 218), (x+23, 218)], green)
    flow([(602, 267), (602, 298), (82, 298), (82, 267)], green)
    box(175, 285, 334, 24, 'white')
    text(342, 297, 'Restore the VM before correction or official grading', green, 7.75, True)

    stage(321, 'C', 'Separate feedback from evaluation', 'Paired runs on the same starting image', ink)
    node(4, 351, 175, 'Solver arms', 'B0 baseline   /   B1 self-check\nPicidae feedback', ink, '#F2F5F9')
    node(209, 351, 215, 'Independent final audits', 'Trajectory review and state checks\nfor every arm', ink, '#F2F5F9')
    node(454, 351, 99, 'Grader', 'Official\nscore', ink, '#F2F5F9')
    node(583, 351, 118, 'Analysis', 'Compare with\nhuman labels', ink, '#F2F5F9')
    for x in (179, 424, 553):
        flow([(x, 382), (x+30, 382)], ink)
    text(4, 431, 'Only Picidae receives online verifier feedback.', copper, 7.35, True, 'left')
    text(701, 431, 'Final audits never feed back to the solver.', ink, 7.35, True, 'right')
    for ext in ('pdf', 'svg', 'png'):
        metadata = {'CreationDate': None} if ext == 'pdf' else {'Date': None} if ext == 'svg' else {}
        path = out / f'architecture.{ext}'
        fig.savefig(path, dpi=300, metadata=metadata)
        if ext == 'svg':
            lines = path.read_text(encoding='utf8').splitlines()
            path.write_text(''.join(line.rstrip() + '\n' for line in lines), encoding='utf8', newline='\n')
    plt.close(fig)


if __name__ == '__main__':
    import sys
    if '--architecture' not in sys.argv:
        supporting_figures()
    with plt.rc_context({'svg.hashsalt': 'picidae-architecture'}):
        architecture()
