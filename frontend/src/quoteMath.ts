// Descriptive quote arithmetic only. No independent probability, fee estimate or order execution.
export function quoteNumber(v:unknown):number|null {
 if(typeof v!=='string'||!/^\d+(\.\d{1,4})?$/.test(v))return null;
 const n=Number(v);return Number.isFinite(n)&&n>=0&&n<=1?n:null;
}
export function quotePercent(m:{yes_bid?:unknown;yes_ask?:unknown}){
 const b=quoteNumber(m.yes_bid),a=quoteNumber(m.yes_ask);
 if(b===null||a===null||b<=0||a>=1||a<b)return null;
 const yes=(a+b)/2*100;return {yes,no:100-yes};
}
export function scenarioAmount(ask:unknown,quantity:unknown){
 const a=quoteNumber(ask);
 if(a===null||a<=0||a>=1||typeof quantity!=='number'||!Number.isSafeInteger(quantity)||quantity<1||quantity>10000)return null;
 const cost=Math.round(a*10000)*quantity/10000;
 return {cost,maxLoss:cost,payout:quantity,gainIfWin:quantity-cost};
}
