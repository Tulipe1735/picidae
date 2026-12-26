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
    fig, ax = plt.subplots(figsize=(7.05, 4.45))
    fig.subplots_adjust(0, 0, 1, 1)
    ax.set(xlim=(0, 705), ylim=(445, 0))
    ax.axis('off')
    navy, green, copper = '#245A93', '#06675E', '#97431F'
    slate = '#445D71'

    def box(x, y, w, h, fill, edge='none', r=5, lw=.8, zorder=1):
        ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle=f'round,pad=0,rounding_size={r}',
                                    facecolor=fill, edgecolor=edge, lw=lw, zorder=zorder))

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
        text(653, y+9, note, slate, 7.3, False, 'right')

    def node(x, y, w, title, body, color, fill='white'):
        box(x, y, w, 62, fill, color)
        text(x+w/2, y+15, title, color, 8.1, True)
        text(x+w/2, y+41, body)

    stage(3, 'A', 'Online verification', 'One fixed program per run', green)
    node(6, 32, 135, 'Task intent', 'Required outcomes\nand constraints', navy)
    node(168, 32, 148, 'Compiler', 'Bind probes and\nwrite predicates', navy)
    box(345, 32, 165, 62, '#EBF3FC', navy)
    text(427.5, 47, 'Saved verifier', navy, 8.1, True)
    for i, x in enumerate([380, 427.5, 475]):
        box(x-15, 61, 30, 21, navy if i == 0 else 'white', navy, 3, .65)
        text(x, 71.5, f'R{i}', 'white' if i == 0 else navy, 7.8, True)
        if i:
            flow([(x-32.5, 71.5), (x-15, 71.5)], navy)
    flow([(141, 63), (168, 63)], navy)
    flow([(316, 63), (345, 63)], navy)

    box(4, 126, 652, 120, '#ECF6F3', zorder=.5)
    flow([(427, 94), (427, 109), (310, 109), (310, 137)], navy)
    flow([(427, 109), (558, 109), (558, 137)], navy)
    text(363, 120, 'Probes', navy, 7.1, True)
    text(502, 120, 'Predicates', navy, 7.1, True)
    box(14, 137, 127, 98, 'white', green)
    text(77.5, 154, 'Solver', green, 8.2, True)
    text(77.5, 179, 'Deliver a result\nin the guest VM')
    ax.plot([25, 130], [198, 198], color='#C6DED9', lw=.6)
    text(77.5, 216, 'Correct and retry\nwithin budget', slate, 7.25)
    box(164, 137, 288, 98, 'white', green)
    text(308, 153, 'Inspect the VM snapshot', green, 8.1, True)
    for i, (backend, action) in enumerate([
        ('Guest probe', 'Read files and window state'),
        ('Browser', 'Refresh in ego or the original tab'),
        ('Rust + AT-SPI', 'Open results and inspect details'),
    ]):
        y = 175 + 22*i
        ax.plot([174, 442], [y-11, y-11], color='#C6DED9', lw=.52)
        text(174, y, backend, green, 7.2, True, 'left')
        text(256, y, action, ink, 7.05, False, 'left')
    box(475, 137, 171, 98, 'white', green)
    text(560.5, 153, 'Oracle', green, 8.1, True)
    text(560.5, 178, 'Check facts and judge\nvisual or semantic evidence', ink, 7.15)
    ax.plot([487, 634], [198, 198], color='#C6DED9', lw=.6)
    text(560.5, 216, 'Verdict and evidence\nfor each requirement', green, 7.25, True)
    for x in (141, 452):
        flow([(x, 186), (x+23, 186)], green)
    flow([(502, 235), (502, 264), (77, 264), (77, 235)], green)
    box(116, 253, 346, 22, 'white')
    text(289, 264, 'Restore the VM and return findings to the solver', green, 7.6, True)

    stage(316, 'B', 'Offline verifier revision', 'Development cases only', copper)
    flow([(610, 235), (610, 293), (238, 293), (238, 349)], copper, True)
    box(288, 282, 274, 21, 'white')
    text(425, 293, 'Saved facts and per-requirement verdicts', copper, 7.35, True)
    node(6, 349, 130, 'Human audit', 'Label each\nrequirement', ink, '#F2F5F9')
    node(159, 349, 157, 'Compare judgments', 'Identify false accepts\nand false rejects', copper, '#FFF5EC')
    node(339, 349, 135, 'Revise checks', 'Propose a fix for\nthe counterexamples', copper)
    node(497, 349, 159, 'Regression test', 'Replay errors and\ncorrect controls', copper, '#FFF5EC')
    for x in (136, 316, 474):
        flow([(x, 380), (x+23, 380)], copper)
    flow([(656, 380), (688, 380), (688, 63), (510, 63)], copper)
    box(528, 43, 146, 40, 'white')
    text(601, 52, 'Save a new version', copper, 7.65, True)
    text(601, 74, 'for future runs', copper, 7.45)
    ax.plot([529, 674], [63, 63], color=copper, lw=.92)
    text(330, 430, 'Accept a revision only if it fixes errors without introducing new ones on the labeled cases.',
         slate, 7.25)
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
