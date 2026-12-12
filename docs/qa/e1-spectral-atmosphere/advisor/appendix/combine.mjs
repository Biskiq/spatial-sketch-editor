// Merge the two known numeric CSVs from analyze.mjs. Later entries supersede identical seed keys.
import {readFileSync} from 'node:fs';
const saved=new Map();
let header;
for (const file of process.argv.slice(2)){
 const [first,...rows]=readFileSync(file,'utf8').trim().split(/\r?\n/);
 if(header&&first!==header)throw Error('Mismatched CSV columns');
 header=first;
 for(const row of rows){
 const [id,,,model]=row.split(',');
 if(!id.includes('_g'))saved.set(id+'\x00'+model,row);
 }
}
console.log(header);
for(const key of [...saved.keys()].sort())console.log(saved.get(key));
