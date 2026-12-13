import { StreamDevice, StreamProfile } from '@/types/stream';

type JsonObject=Record<string,unknown>;
const object=(value:unknown):JsonObject=>(value&&typeof value==='object'&&!Array.isArray(value)?value as JsonObject:{});
const array=(value:unknown):unknown[]=>(Array.isArray(value)?value:[]);
const text=(value:unknown)=>(typeof value==='string'?value:'');
const number=(value:unknown)=>(typeof value==='number'?value:0);

const BILLING_SECTION_KEYS=['billing-info','billing-details','billing_&_payments'];

export interface DisneySubscriptionSummary{plan:string;cadence:'Tahunan'|'Bulanan'|'Tidak diketahui';amount:number;currency:string;nextBillingDate:string;lastPaymentDate:string;paymentMethod:string;daysLeft:number}

export function parseDisneySubscription(payload:unknown):DisneySubscriptionSummary{
 const data=object(payload),content=object(object(data.data).content),sections=array(content.sections).map(object);
 const subscription=object(array(object(sections.find(section=>section.key==='subscription-info')).items)[0]);
 const planLine=object(array(subscription.lineItems)[0]),planVariables=object(object(object(planLine.name).copy).variables);
 const price=object(object(object(object(planLine.price).copy).variables).PRICE);
 const cadenceKey=text(object(planVariables.OFFER_CADENCE).text),planKey=text(object(planVariables.OFFER_NAME).text)||text(object(object(subscription.headlineImage).altText).text);
 const billing=sections.find(section=>BILLING_SECTION_KEYS.includes(text(section.key)))||sections[1]||{};
 const items=array(object(billing).items).map(object);
 const payment=items.find(item=>item.key==='payment_method')||{},next=items.find(item=>item.key==='billing_upcoming_charge'||item.key==='billing_next_payment')||items[1]||{},last=items.find(item=>item.key==='billing_last_payment')||items[2]||{};
 const line=(item:JsonObject)=>object(array(item.lineItems)[0]);
 const date=(item:JsonObject)=>text(object(object(object(object(line(item).name).copy).variables).date).date);
 const paymentLine=line(payment),paymentText=text(object(object(object(paymentLine.imageText).text).copy).text),paymentAlt=text(object(object(object(paymentLine.imageText).image).altText).text);
 const nextDate=date(next),lastDate=date(last),nextMs=Date.parse(nextDate);
 return {plan:planKey.includes('premium')?'Disney+ Premium':planKey||'Disney+',cadence:cadenceKey.includes('annual')?'Tahunan':cadenceKey.includes('month')?'Bulanan':'Tidak diketahui',amount:number(price.amount),currency:text(price.currency)||'IDR',nextBillingDate:nextDate,lastPaymentDate:lastDate,paymentMethod:`${paymentAlt.includes('visa')?'Visa':'Kartu'} ${paymentText}`.trim(),daysLeft:Number.isFinite(nextMs)?Math.max(0,Math.ceil((nextMs-Date.now())/86400000)):0};
}

export function parseDisneyProfiles(payload:unknown):StreamProfile[]{
 const data=object(payload),profiles=array(object(object(object(data.data).me).account).profiles).map(object);
 return profiles.map((profile,index)=>{
  const attributes=object(profile.attributes),parentalControls=object(attributes.parentalControls);
  const image=array(object(profile.avatar).images).map(object)[0]||{};
  return {id:text(profile.id),name:text(profile.name)||`Profil ${index+1}`,avatar:text(image.url),pin:'••••',isLocked:parentalControls.isPinProtected===true,isOwner:attributes.isDefault===true};
 }).filter(profile=>profile.id);
}

export function parseDisneyDevices(payload:unknown):StreamDevice[]{
 const data=object(payload),devices=array(object(object(data.data).listAccountDevices).devices).map(object);
 const toDeviceType=(formFactor:string):StreamDevice['type']=>formFactor==='SmartTV'?'TV':formFactor==='Smartphone'?'HP':formFactor==='Tablet'?'Tablet':'Web / PC';
 return devices.map(device=>{
  const hardware=object(device.accountDevice),session=object(device.sessionDetails),profileInfo=object(session.profileInfo),physical=object(object(device.locationV2).physical);
  const runtime=text(hardware.applicationRuntime),profile=text(hardware.deviceProfile),generatedOn=text(session.generatedOn);
  const location=[text(physical.cityName),text(physical.stateName),text(physical.countryCode)].filter(Boolean).join(', ');
  return {id:text(hardware.deviceId),name:[runtime,profile].filter(Boolean).join(' · ')||text(hardware.friendlyDeviceName)||'Perangkat Disney+',type:toDeviceType(text(hardware.formFactor)),lastActive:generatedOn?new Date(generatedOn).toLocaleString('id-ID'):'-',profileName:text(profileInfo.profileName)||undefined,profileId:text(session.profileId)||undefined,location:location||undefined,sessionStartedAt:generatedOn||undefined,isTrusted:false,isCurrentDashboard:false};
 }).filter(device=>device.id);
}

export const parseDisneyIdentityEmail=(payload:unknown)=>text(object(object(object(object(payload).data).me).identity).email);
export const parseDisneyActionGrant=(payload:unknown)=>text(object(object(object(payload).data).authenticateWithOtp).actionGrant);
export const parseDisneyExchangedGrant=(payload:unknown)=>text(object(object(object(payload).data).exchangeAccessTokenForActionGrant).actionGrant);
export const parseDisneyAccepted=(payload:unknown,field:string)=>object(object(object(payload).data)[field]).accepted===true;
