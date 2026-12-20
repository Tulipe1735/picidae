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
 ('Expected outcome','No order sent',blue),('Oracle','No source access',blue),
 ('Frozen checks','No POST to /orders',blue),('Replay','Clean and faulty builds',teal),
 ('Trigger','Submit an empty form',rust),('Actor','Reads UI source',rust),
 ('Editable steps','Click the submit button',rust),('Evidence','Validation + traffic',teal)],
 [(0,1),(1,2),(2,3),(4,5),(5,6),(6,7),(3,7)])
concept('dispatch',[
 ('Bind window','Process, time and title',blue),('Resolve control','Accessibility tree',blue),
 ('Unique match','Invoke control',teal),('Observe','Record resulting state',teal),
 ('Takeover monitor','Cancel pending action',rust),('No usable match','Capture target only',blue),
 ('Locate visually','Check revision and crop',blue),('Fresh target','Hit test or local click',teal)],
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
    fig, ax = plt.subplots(figsize=(7, 3.16))
    fig.subplots_adjust(0, 0, 1, 1)
    ax.set(xlim=(0, 700), ylim=(0, 316))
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

    box(1,85,279,230,'#EFF5FB')
    box(420,85,279,230,'#EBF6F3')
    label(140,294,'01   Design the test',blue,9,True)
    label(560,294,'02   Replay on each build',teal,9,True)
    node(12,236,101,'intent.md','Versioned\nuser intent',blue)
    node(12,141,101,'Repository','Routes and\ncontrols',blue)
    node(144,236,124,'Oracle designer','Outcome only\nNo source code',blue)
    node(144,141,124,'Action binder','Trigger and\nsource context',blue)
    flow([(113,236),(144,236)],blue)
    flow([(62,205),(62,189),(128,189),(128,154),(144,154)],blue)
    label(91,197,'Trigger',blue,7)
    flow([(113,132),(144,132)],blue)
    box(293,110,114,157,rust+'0D',rust)
    label(350,247,'Frozen plan',rust,8.5,True)
    label(350,227,'plan.json',ink)
    ax.plot([304,396],[211,211],lw=.6,color=rust,alpha=.45)
    label(350,193,'Assertions',rust,8,True)
    label(350,175,'Checks digest',ink)
    label(350,148,'Actions',rust,8,True)
    label(350,130,'Bound steps',ink)
    for y in (236,141):
        flow([(268,y),(293,y)],blue)
    box(432,110,84,157,'white',teal)
    label(474,211,'Executor\nsession',teal,8,True)
    label(474,156,'One API\nfor both\nbackends')
    flow([(407,189),(432,189)],teal)
    node(540,236,147,'Web TaskSpace','ego-browser\nPage API / CDP',teal)
    node(540,141,147,'Native window','Rust worker\nAccessibility or vision',teal)
    for y in (236,141):
        flow([(516,y),(540,y)],teal)
    flow([(687,236),(694,236),(694,78),(614,78),(614,64)],teal)
    ax.plot([614,614],[110,78],color=teal,lw=1)
    box(1,1,698,64,'#F3F5F8')
    label(605,45,'Observations',teal,8,True)
    label(605,21,'UI state, requests, focus')
    label(350,45,'Independent evaluation',ink,8,True)
    label(350,21,'Check both builds and foreground input')
    label(103,45,'Report and triage',rust,8,True)
    label(103,21,'Recheck or repair locators')
    flow([(350,110),(350,60)])
    flow([(512,33),(469,33)])
    flow([(232,33),(188,33)])
    flow([(103,65),(103,76),(314,76),(314,110)],rust)
    label(208,87,'Rebind steps only',rust,7)
    fig.savefig(out/'architecture.pdf')
    plt.close(fig)


architecture()
