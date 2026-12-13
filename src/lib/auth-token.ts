const encoder=new TextEncoder();
const secret=()=>process.env.AUTH_SECRET||'stream-panel-local-development-secret-change-me';
async function signature(value:string){const key=await crypto.subtle.importKey('raw',encoder.encode(secret()),{name:'HMAC',hash:'SHA-256'},false,['sign']);const result=new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode(value)));return btoa(String.fromCharCode(...result)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
export async function createOwnerToken(){const value=`owner.${Date.now()+60*60*24*7*1000}`;return `${value}.${await signature(value)}`}
export async function verifyOwnerToken(token?:string){if(!token)return false;const parts=token.split('.');if(parts.length!==3)return false;const value=`${parts[0]}.${parts[1]}`;return parts[0]==='owner'&&Number(parts[1])>Date.now()&&parts[2]===await signature(value)}
