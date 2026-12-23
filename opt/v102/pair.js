'use strict';
// node opt/v102/pair.js a.tsv b.tsv — paired clears, rescued/regressed, exact McNemar.
const fs=require('node:fs');
const read=f=>new Map(fs.readFileSync(f,'utf8').trim().split('\n').map(l=>{const c=l.split('\t');return [c[0],c[1]==='clear']}));
const [a,b]=process.argv.slice(2).map(read);let n=0,ca=0,cb=0,up=0,down=0;
for(const [k,x] of a){if(!b.has(k))continue;const y=b.get(k);n++;ca+=x;cb+=y;if(!x&&y)up++;if(x&&!y)down++;}
const lc=(k)=>{let s=0;for(let i=1;i<=k;i++)s+=Math.log(i);return s};
const m=up+down,lo=Math.min(up,down);let p=0;for(let k=0;k<=lo;k++)p+=Math.exp(lc(m)-lc(k)-lc(m-k)-m*Math.LN2);
console.log(`n=${n} A=${(100*ca/n).toFixed(2)}% B=${(100*cb/n).toFixed(2)}% B-A=${(100*(cb-ca)/n).toFixed(2)}pp rescued=${up} regressed=${down} p=${Math.min(1,2*p).toExponential(2)}`);
