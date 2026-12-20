def lum(h):
    h=h.lstrip('#'); r,g,b=[int(h[i:i+2],16)/255 for i in (0,2,4)]
    f=lambda c: c/12.92 if c<=0.04045 else ((c+0.055)/1.055)**2.4
    return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b)
def cr(a,b):
    la,lb=sorted([lum(a),lum(b)],reverse=True); return (la+0.05)/(lb+0.05)
def mix(fg,bg,a):
    fg=fg.lstrip('#'); bg=bg.lstrip('#')
    return '#'+''.join('%02X'%round(int(fg[i:i+2],16)*a+int(bg[i:i+2],16)*(1-a)) for i in (0,2,4))
import sys
for name,t in [("LIGHT current",dict(paper="#EEF3EC",raised="#F8FBF7",rule="#C9D6CB",ink="#17233B",soft="#4E5D72",pencil="#626A70",margin="#B23A3A",onm="#FFFFFF",held="#2E6B4A",msoft=("#B23A3A",0.10))),
               ("DARK current",dict(paper="#16171B",raised="#1F2026",rule="#33343C",ink="#EEEAE2",soft="#B8B3A9",pencil="#A29D94",margin="#E8837A",onm="#16171B",held="#8CCBA5",msoft=("#E8837A",0.12))),
               ("DARK proposed",dict(paper="#1E1D1A",raised="#272622",rule="#3D3B36",ink="#E4DFD3",soft="#B3AC9E",pencil="#A19A8C",margin="#E08A7E",onm="#1E1D1A",held="#8FC6A3",msoft=("#E08A7E",0.12)))]:
    print("==",name)
    msoft=mix(t['msoft'][0],t['paper'],t['msoft'][1])
    pairs=[("ink/paper",t['ink'],t['paper']),("ink/raised",t['ink'],t['raised']),("ink-soft/paper",t['soft'],t['paper']),("ink-soft/raised",t['soft'],t['raised']),
           ("pencil/paper",t['pencil'],t['paper']),("pencil/raised",t['pencil'],t['raised']),("margin/paper",t['margin'],t['paper']),("margin/raised",t['margin'],t['raised']),
           ("on-margin/margin",t['onm'],t['margin']),("held/paper",t['held'],t['paper']),("paper/ink (btn text)",t['paper'],t['ink']),
           ("ink/margin-soft",t['ink'],msoft),("ink-soft/margin-soft",t['soft'],msoft),("margin/margin-soft",t['margin'],msoft),
           ("rule/paper (non-text)",t['rule'],t['paper']),("rule/raised (input border)",t['rule'],t['raised']),("ink-soft/ink (n/a)",t['soft'],t['paper']),
           ("margin-rule@50%/paper",mix(t['margin'],t['paper'],0.5),t['paper'])]
    for n,a,b in pairs: print(f"  {n:28s} {a} on {b}: {cr(a,b):5.2f}")
