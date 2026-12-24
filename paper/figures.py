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
    fig, ax = plt.subplots(figsize=(7, 4.05))
    fig.subplots_adjust(0, 0, 1, 1)
    ax.set(xlim=(0, 700), ylim=(0, 405))
    ax.axis('off')

    def box(x, y, w, h, fill, edge='none'):
        ax.add_patch(FancyBboxPatch((x,y),w,h,boxstyle='round,pad=0,rounding_size=6',
                                    linewidth=.8,facecolor=fill,edgecolor=edge))

    def label(x, y, s, color=ink, size=7.5, bold=False):
        ax.text(x,y,s,color=color,fontsize=size,weight='bold' if bold else 'normal',
                ha='center',va='center',linespacing=1.4)

    def flow(points, color=ink):
        ax.plot(*zip(*points[:-1]), color=color,lw=1)
        ax.annotate('',points[-1],points[-2],arrowprops=dict(
            arrowstyle='-|>',lw=1,color=color,shrinkA=0,shrinkB=0))

    def node(x,y,w,title,body,color):
        box(x,y-31,w,62,'white',color)
        label(x+w/2,y+15,title,color,8,True)
        label(x+w/2,y-9,body)

    purple = '#68429A'
    box(1,291,698,113,'#EFF5FB')
    label(350,385,'01   Reproduce the issue before editing',blue,9,True)
    node(12,332,142,'Issue or saved plan','Explore the buggy UI\nor load a replay plan',blue)
    node(182,332,145,'Baseline replay','Require a failed check\non the buggy build',blue)
    node(355,332,150,'Fixed plan','Expected behavior\nand interaction steps',blue)
    node(533,332,154,'MCP session','Pin plan and viewports\nSet the round limit',blue)
    for x in (154,327,505):
        flow([(x,332),(x+28,332)],blue)

    box(1,92,698,187,'#EAF6F2')
    label(197,259,'02   Verify one Web patch per round',teal,9,True)
    node(12,202,142,'Coding agent','Edit and rebuild\none candidate',ink)
    node(182,202,145,'Web replay','ego-browser TaskSpace\nor Playwright',teal)
    node(355,202,150,'Evaluate evidence','UI state, requests,\nconsole and screenshots',teal)
    node(533,202,154,'Pass','Submit the patch for\nindependent grading',ink)
    for x in (154,327,505):
        flow([(x,202),(x+28,202)],teal)
    flow([(610,301),(610,283),(430,283),(430,233)],blue)
    label(519,216,'Static',teal,6.4,True)
    label(169,216,'MCP',teal,6.4,True)
    box(12,103,315,48,'white',rust)
    label(169,137,'Repair feedback',rust,8,True)
    label(169,117,'Step, expected vs. actual, and screenshots')
    flow([(430,171),(430,127),(327,127)],rust)
    label(379,140,'Bug',rust,7,True)
    flow([(83,151),(83,171)],rust)
    box(490,103,197,48,'white',purple)
    label(588,137,'Optional viewport probe',purple,8,True)
    label(588,117,'Repeat checks before accepting')
    flow([(468,171),(468,146),(490,146)],purple)
    flow([(614,151),(614,171)],purple)
    ax.plot([490,449,449,430],[111,111,127,127],color=rust,lw=1)
    label(349,80,'Review blocked runs. Stop after the last unsuccessful round.',ink,7.5)

    box(1,1,698,65,'#F1F3F7')
    label(112,46,'03   Desktop execution',ink,8,True)
    label(112,23,'Separate MCP entry point')
    label(350,46,'Lock all target windows',teal,8,True)
    label(350,23,'Serialize overlapping plans')
    label(589,46,'Rust worker or CDP',teal,8,True)
    label(589,23,'Record actions and observations')
    flow([(205,34),(250,34)])
    flow([(450,34),(495,34)])
    for ext in ('pdf', 'svg', 'png'):
        fig.savefig(out/f'architecture.{ext}', dpi=300)
    plt.close(fig)


architecture()
