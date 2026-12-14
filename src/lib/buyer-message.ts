export interface BuyerMessageInput {
  service: string;
  email: string;
  profile: string;
  pin: string;
  plan: string;
  typeText: string;
  duration: string;
  expiresAt: string;
  accessCode: string;
  accessUrl: string;
  sellerUsername: string;
}

export const durationDays = (duration: string): number => {
  const match = duration.match(/(\d+)\s*(minggu|bulan|hari|week|weeks|month|months|day|days|bln|w|m|d|b)?/i);
  if (!match) return 7;
  const value = Number(match[1]);
  const unit = (match[2] || 'd').toLowerCase();
  if (unit === 'minggu' || unit.startsWith('w')) return value * 7;
  if (unit === 'bulan' || unit === 'bln' || unit.startsWith('m') || unit.startsWith('b')) return value * 25;
  return value;
};

const durationLabel = (duration: string): string => {
  const days = durationDays(duration);
  if (days % 25 === 0) return days === 25 ? '1 month' : `${days / 25} months`;
  if (days % 7 === 0) return days === 7 ? '1 week' : `${days / 7} weeks`;
  return `${days} days`;
};

const formatExpiry = (iso: string): string => {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const planUsers = (plan: string): number => Number(plan.match(/\d+/)?.[0] || 1);

export const defaultTypeText = (service: string, plan: string, profileCount: number): string => {
  if (service === 'Disney+') return '10 users';
  const users = planUsers(plan);
  return `${users} user | ${users} profile`;
};

export function buildBuyerMessage(input: BuyerMessageInput): string {
  const isDisney = input.service === 'Disney+';
  const brand = isDisney ? '𝗗𝗜𝗦𝗡𝗘𝗬+ 𝗛𝗢𝗧𝗦𝗧𝗔𝗥' : 'NETFLIX PREMIUM';
  const serviceName = isDisney ? 'disney+' : 'netflix';
  const loginLabel = isDisney ? 'via OTP' : 'via kode';
  const seller = input.sellerUsername.trim().startsWith('@') ? input.sellerUsername.trim() : `@${input.sellerUsername.trim()}`;
  return `f.ㅤ${brand} ♡
a little note from ${seller}.

your ${serviceName} access is ready.
here's your account details. ♡

﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌
♡  𝗔𝗖𝗖𝗢𝗨𝗡𝗧 𝗗𝗘𝗧𝗔𝗜𝗟𝗦
....................................................

𓄲 email :
${input.email}
𓄲 login : ${loginLabel}
𓄲 profile : ${input.profile}
𓄲 pin : ${input.pin}
𓄲 type : ${input.typeText}
𓄲 duration : ${durationLabel(input.duration)}
𓄲 expired : ${formatExpiry(input.expiresAt)}
𓄲 code access : ${input.accessCode}
𓄲 url access : ${input.accessUrl}

﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌
♡  𝗧𝗘𝗥𝗠𝗦 & 𝗖𝗢𝗡𝗗𝗜𝗧𝗜𝗢𝗡𝗦
....................................................

① wajib ss login dalam 1×24 jam.
② otp hanya dilakukan dalam 1x!
no logout, uninstall, clear data.
③ jangan usil ke profil lain.
④ jangan otak-atik pengaturan.
⑤ dilarang ubah PIN & password.
⑥ hanya login di 1 device.
⑦ durasi 1 bulan = 25 hari.
⑧ pelanggaran dikenakan denda.

﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌

please read the terms carefully.
thank you for choosing us! ♡`;
}
