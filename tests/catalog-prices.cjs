// Render the shop's actual card markup and CSS in Chrome without network access.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const html=fs.readFileSync('index.html','utf8');
const slice=(start,end)=>{
  const a=html.indexOf(start),b=html.indexOf(end,a+start.length);
  assert(a>=0&&b>a,start);
  return html.slice(a,b);
};
const styles=[...html.split('<script')[0].matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)].map(m=>m[0]).join('\n');
const badge=html.match(/function techBadge\(p\).*/)[0];
const code=slice('function techType(p)','function techItems(p)')+
  html.match(/function techItems\(p\).*/)[0]+'\n'+badge+'\n'+
  slice('prods.map(p=>`<div class="product',").join(''):'<div class=\"empty\">No hay productos") + ").join('')";
const prods=[
  {name:'Laptop Gigabyte Gaming A16 VH',cat:'Laptops',price:1890,tech:{processor:'Intel Core i7-13620H',ram:32,storage:1024,diskType:'SSD NVMe'}},
  {name:'Laptop Gigabyte AERO X16',cat:'Laptops',price:1690,tech:{processor:'AMD Ryzen™ AI 7 350',ram:16,storage:1024,diskType:'SSD'}},
  {name:'Laptop Pro',cat:'Laptops',price:1350,tech:{processor:'Intel Core Ultra 9 285HX Series 2 de alto rendimiento',ram:32,storage:2048,diskType:'SSD M.2 PCIe NVMe'}},
  {name:'Samsung A17',cat:'Celulares',price:200,tech:{ram:4,storage:128}}
].map((p,i)=>({...p,id:i+1}));
const cards=vm.runInNewContext(code,{prods,esc:String,money:String,edConditionBadge:()=>'',productImage:()=>'',catalogColors:()=>''});
const widths=[320,360,390,430,650,651,768,1024,1280,1440,1920];
function check(styles,cards,widths){
  const results=[];
  for(const width of widths){
    const frame=document.createElement('iframe');
    frame.style.cssText='border:0;width:'+width+'px;height:3200px';
    document.body.append(frame);
    const doc=frame.contentDocument;
    doc.open();
    doc.write('<!doctype html><meta charset="utf-8">'+styles+'<main class="wrap">'+
      ['products','deptProducts'].map(id=>'<div class="products" id="'+id+'">'+cards+'</div>').join('')+'</main>');
    doc.close();
    const nodes=doc.querySelectorAll('.product');
    if(nodes.length!==8)throw Error('Missing cards');
    const gaps=[];
    for(const card of nodes)card.style.setProperty('--ed-name-height',width<=650?'44px':'22px');
    for(const card of nodes){
      const bottom=Math.max(...Array.from(card.querySelectorAll('.tech-chip'),e=>e.getBoundingClientRect().bottom));
      const price=card.querySelector('.price').getBoundingClientRect();
      const button=card.querySelector('.catalog-actions button').getBoundingClientRect();
      if(!Number.isFinite(bottom)||price.height<20||button.height<=0)throw Error('Missing layout');
      gaps.push(price.top-bottom,button.top-price.bottom);
    }
    for(const root of doc.querySelectorAll('.products')){
      const [a,b]=Array.from(root.querySelectorAll('.price'),e=>e.getBoundingClientRect());
      if(width>320&&Math.abs(a.top-b.top)>1)throw Error('Misaligned laptop prices at '+width);
    }
    results.push([width,Math.min(...gaps)]);
    frame.remove();
  }
  document.body.innerHTML='<pre id="price-gaps">'+JSON.stringify(results)+'</pre>';
}
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'catalog-prices-'));
try{
  const file=path.join(tmp,'index.html');
  const args=JSON.stringify([styles,cards,widths]).replaceAll('<','\\u003c');
  fs.writeFileSync(file,'<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src '+ "'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"+'"><body><script>('+check+')(...'+args+')</script>');
  const dom=execFileSync(process.env.CHROME_BIN||'google-chrome',['--headless','--disable-gpu','--disable-background-networking','--no-first-run','--user-data-dir='+tmp+'/chrome','--dump-dom','file://'+file],
      {timeout:40000,encoding:'utf8',maxBuffer:4e6,stdio:['ignore','pipe','pipe']});
  const output=dom.match(/<pre id="price-gaps">([^<]+)<\/pre>/);
  assert(output,'Chrome did not measure the catalog');
  const rows=JSON.parse(output[1]);
  assert.equal(rows.length,widths.length);
  for(const [width,gap] of rows){
    console.log(width+' px, minimum gap '+gap+' px');
    assert(gap>=4,'Price overlaps specifications or buttons at '+width+'px');
  }
}finally{fs.rmSync(tmp,{force:true,recursive:true});}
