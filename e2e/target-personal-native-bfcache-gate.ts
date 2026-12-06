/**
 * C17 strict browser-evidence decision. This is intentionally pure:
 * unit tests exercise synthetic DATA, never simulated browser lifecycle
 * events. The real witness is the independent native Chrome/CDP harness.
 */
export type NativeCacheNotUsedEvent={
  frameId?:string;
  loaderId?:string;
  reasons:{reason:string;type?:string}[];
};
export type NativeBackEvidence={
  initialPageShowObserved:boolean;
  postBackPageShowObserved:boolean;
  persisted:boolean|null|undefined;
  originalDocumentToken:string|null|undefined;
  returnedDocumentToken:string|null|undefined;
  topFrameId:string|null|undefined;
  returnedLoaderId:string|null|undefined;
  backReasonStartIndex:number|null|undefined;
  cacheNotUsed:readonly NativeCacheNotUsedEvent[];
};

export function matchingNativeBackReasons(evidence:NativeBackEvidence){
  const {topFrameId,returnedLoaderId,backReasonStartIndex,cacheNotUsed}=evidence;
  if(!topFrameId||!returnedLoaderId||
     backReasonStartIndex===null||backReasonStartIndex===undefined||
     !Number.isSafeInteger(backReasonStartIndex)||
     backReasonStartIndex<0||backReasonStartIndex>cacheNotUsed.length)return [];
  return cacheNotUsed.slice(backReasonStartIndex)
    .filter(event=>event.frameId===topFrameId&&event.loaderId===returnedLoaderId)
    .flatMap(event=>event.reasons)
    .filter(reason=>typeof reason.reason==="string"&&reason.reason.trim().length>0);
}

export function validateNativeBackEvidence(
  evidence:NativeBackEvidence,{strict=true}:{strict?:boolean}={}
):"restored"|"not_restored"{
  if(!evidence.initialPageShowObserved)
    throw Error("Missing real initial pageshow");
  if(!evidence.postBackPageShowObserved)
    throw Error("Missing real post-Back pageshow");
  if(typeof evidence.persisted!=="boolean")
    throw Error("Post-Back pageshow persisted value is not boolean");
  if(typeof evidence.originalDocumentToken!=="string"||
     !evidence.originalDocumentToken||
     typeof evidence.returnedDocumentToken!=="string"||
     !evidence.returnedDocumentToken)
    throw Error("Missing original/returned document token");
  if(evidence.persisted){
    if(evidence.returnedDocumentToken!==evidence.originalDocumentToken)
      throw Error("Restored page did not retain the original document token");
    return "restored";
  }
  if(evidence.returnedDocumentToken===evidence.originalDocumentToken)
    throw Error("Cache miss reused the original document token");
  if(strict&&matchingNativeBackReasons(evidence).length===0)
    throw Error("Unexplained native cache miss for the returned top-level loader");
  return "not_restored";
}

/** A session body parsed and validated by the real client is stronger than
 * HTTP status alone. Chromium can report a late ERR_ABORTED even when the
 * application consumed the body. This exception is diagnostic-only.
 * Strict C17 (default) requires CDP loadingFinished in addition to the
 * correlated validated-body mark; never certify an aborted request. */
export type NativeSessionRead={
  path:string;method:string;requestOrder:number;startedWallMs:number;
  witness:string|null;status?:number;responseOrder?:number;finishedOrder?:number;
  failed?:boolean;failureReason?:string;cancelled?:boolean;
  fromServiceWorker?:boolean;fromDiskCache?:boolean;fromPrefetchCache?:boolean;cacheServed?:boolean;
};
export type NativeParsedMark={name:string;at:number};
export function nativeParsedSessionProof(
  read:NativeSessionRead, marks:readonly NativeParsedMark[], backReadMark:number|null,
  {strict=true}:{strict?:boolean}={}
):{parsedAt:number;transport:"completed"|"late-abort"}|null{
  if(backReadMark===null||!Number.isSafeInteger(backReadMark)||backReadMark<0||
    !Number.isSafeInteger(read.requestOrder)||read.requestOrder<=backReadMark||
    read.path!=="/api/target-staging/session"||read.method!=="GET"||read.status!==200||
    !Number.isSafeInteger(read.responseOrder)||read.responseOrder!<=read.requestOrder||
    !Number.isFinite(read.startedWallMs)||
    read.fromServiceWorker!==false||read.fromDiskCache!==false||
    read.fromPrefetchCache!==false||read.cacheServed===true||
    !read.witness||!/^[a-f0-9-]{36}$/.test(read.witness))return null;
  const parsed=marks.find(mark=>mark.name==="lumi-e2e:session-parsed:"+read.witness&&
    Number.isFinite(mark.at)&&mark.at>=read.startedWallMs);
  if(!parsed)return null;
  if(!read.failed&&!read.cancelled&&!read.failureReason&&
    Number.isSafeInteger(read.finishedOrder)&&read.finishedOrder!>read.responseOrder!)
    return {parsedAt:parsed.at,transport:"completed"};
  if(strict===false&&read.failed===true&&read.cancelled===true&&read.failureReason==="net::ERR_ABORTED"&&
    read.finishedOrder===undefined)
    return {parsedAt:parsed.at,transport:"late-abort"};
  return null;
}
