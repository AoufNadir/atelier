export function rollSolver(oe,ne,yt){
// Uniform roll jobs need only two capacity checks and one placement pass.
function rollMatrix(job,machine,width,height){
 const groups=oe(job),g=groups[0];
 if(groups.length!==1||job.method!=='recto'||g.bleedLayoutMode!=='perPiece'||
    Object.values(g.outerBleed||{}).some(Boolean)||!(g.quantity>0&&g.quantity<=30000))return null;
 const {left,right,top,bottom}=machine.margins;
 const usable=width-left-right, gap=ne(groups,job.defaultGapMm,job.pairGaps)(g.id,g.id);
 if(!(gap>=0))return null;
 let best;
 for(const rotated of [false,true]){
   const w=rotated?g.h:g.w,h=rotated?g.w:g.h;
   if(g.orientation==='vertical'&&w>h||g.orientation==='horizontal'&&w<h)continue;
   const cols=Math.floor((usable+gap+1e-7)/(w+gap));
   if(cols<1)continue;
   const rows=height?Math.floor((height-top-bottom+gap+1e-7)/(h+gap)):Math.ceil(g.quantity/cols);
   const count=height?cols*rows:g.quantity, span=rows*(h+gap)-gap;
   if(count<1||count>30000)continue;
   if(!best||(height?count>best.count:span<best.span))best={w,h,cols,count,span,rotated};
 }
 if(!best)return null;
 const {w,h,cols,count,span,rotated}=best;
 const full=height||span+top+bottom,y0=top+(full-top-bottom-span)/2;
 const placed=Array.from({length:count},(_,i)=>{
   const row=Math.floor(i/cols),size=Math.min(cols,count-row*cols);
   return {x:left+(usable-size*(w+gap)+gap)/2+i%cols*(w+gap),y:y0+row*(h+gap),
     w,h,rotated,groupId:g.id,color:g.color,bleed:{left:0,right:0,top:0,bottom:0}};
 });
 return {placed,copiesPerSheet:count,sheetsNeeded:Math.ceil(g.quantity/count),wastePercent:100*(1-count*w*h/(width*full)),
 printableArea:{x:left,y:top,w:usable,h:full-top-bottom},sheetWidthMm:width,sheetHeightMm:full,
 rotated,method:'recto',facesPerSheet:1,cutPattern:'rows',alternatives:[]};
}
function matrixBlock(job,machine){
 return rollMatrix(job,machine,job.sheetWidthMm,job.sheetHeightMm)||yt(job,machine);
}
return {rollMatrix,matrixBlock};
}
