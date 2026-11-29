export type BodyPart = {type:'paragraph';text:string}|{type:'list';ordered:boolean;items:string[]}|{type:'asset';assetId:string}|{type:'link';url:string};
export type TextPart=Extract<BodyPart,{type:'paragraph'|'list'}>
export function bodyText(parts:readonly BodyPart[]):string
export function readTextParts(body?:string):TextPart[]
export function instructionSentences(text:string):string[]
export function mediaKind(ref:{kind?:unknown;url?:unknown;title?:unknown}):'image'|'video'|'video-page'|undefined
export function getBodyLayout(step:{body?:string;bodyLayout?:unknown;media?:readonly {assetId:string}[];supplements?:readonly {kind?:string;url:string}[]}):BodyPart[]
