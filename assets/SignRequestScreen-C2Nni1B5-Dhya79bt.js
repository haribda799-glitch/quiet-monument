import{dh as r,de as t}from"./index-DOzgZyN6.js";import{s as M,d as A,l as O,aK as I,O as b,bg as E,bh as w,F as $,ay as z,bS as k,c as p,Z as F,bT as q,bU as P}from"./KeeperAuthProvider-BDSSsoHf.js";import{h as V}from"./CopyToClipboard-i_OQSBJr-D73wum1C.js";import{d as H}from"./Layouts-CaU-iybi-BFcoQtyI.js";import{a as J,i as K}from"./JsonTree-BHzNC-ic-ByTXMG-U.js";import{a as G}from"./ScreenLayout-KqUZAt8c-BgP_5mZO.js";import{c as Q}from"./createLucideIcon-BlfDrhwk.js";import"./index-BbP3371Q.js";import"./index-OUawxo1V.js";import"./ModalHeader-DKqCtraU-DGjMsdNV.js";import"./Screen-BOFfbWHK-CGvkt1Gh.js";import"./index-CWARkn2w-DPnDd5N1.js";const W=[["path",{d:"M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7",key:"1m0v6g"}],["path",{d:"M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z",key:"ohrbg2"}]],Z=Q("square-pen",W),B=p.img`
  && {
    height: ${e=>e.size==="sm"?"65px":"140px"};
    width: ${e=>e.size==="sm"?"65px":"140px"};
    border-radius: 16px;
    margin-bottom: 12px;
  }
`;let X=e=>{if(!F(e))return e;try{let s=q(e);return s.includes("�")?e:s}catch{return e}},Y=e=>{try{let s=P.decode(e),i=new TextDecoder().decode(s);return i.includes("�")?e:i}catch{return e}},ee=e=>{let{types:s,primaryType:i,...l}=e.typedData;return t.jsxs(t.Fragment,{children:[t.jsx(ie,{data:l}),t.jsx(V,{text:(n=e.typedData,JSON.stringify(n,null,2)),itemName:"full payload to clipboard"})," "]});var n};const te=({method:e,messageData:s,copy:i,iconUrl:l,isLoading:n,success:u,walletProxyIsLoading:g,errorMessage:m,isCancellable:h,onSign:c,onCancel:y,onClose:d})=>t.jsx(G,{title:i.title,subtitle:i.description,showClose:!0,onClose:d,icon:Z,iconVariant:"subtle",helpText:m?t.jsx(se,{children:m}):void 0,primaryCta:{label:i.buttonText,onClick:c,disabled:n||u||g,loading:n},secondaryCta:h?{label:"Not now",onClick:y,disabled:n||u||g}:void 0,watermark:!0,children:t.jsxs(H,{children:[l?t.jsx(B,{style:{alignSelf:"center"},size:"sm",src:l,alt:"app image"}):null,t.jsxs(ae,{children:[e==="personal_sign"&&t.jsx(_,{children:X(s)}),e==="eth_signTypedData_v4"&&t.jsx(ee,{typedData:s}),e==="solana_signMessage"&&t.jsx(_,{children:Y(s)})]})]})}),ye={component:()=>{let{authenticated:e}=M(),{initializeWalletProxy:s,closePrivyModal:i}=A(),{navigate:l,data:n,onUserCloseViaDialogOrKeybindRef:u}=O(),[g,m]=r.useState(!0),[h,c]=r.useState(""),[y,d]=r.useState(),[f,C]=r.useState(null),[R,S]=r.useState(!1);r.useEffect((()=>{e||l("LandingScreen")}),[e]),r.useEffect((()=>{s(I).then((a=>{m(!1),a||(c("An error has occurred, please try again."),d(new b(new E(h,w.E32603_DEFAULT_INTERNAL_ERROR.eipCode))))}))}),[]);let{method:j,data:v,confirmAndSign:D,onSuccess:L,onFailure:N,uiOptions:o}=n.signMessage,U={title:o?.title||"Sign message",description:o?.description||"Signing this message will not cost you any fees.",buttonText:o?.buttonText||"Sign and continue"},x=a=>{a?L(a):N(y||new b(new E("The user rejected the request.",w.E4001_USER_REJECTED_REQUEST.eipCode))),i({shouldCallAuthOnSuccess:!1}),setTimeout((()=>{C(null),c(""),d(void 0)}),200)};return u.current=()=>{x(f)},t.jsx(te,{method:j,messageData:v,copy:U,iconUrl:o?.iconUrl&&typeof o.iconUrl=="string"?o.iconUrl:void 0,isLoading:R,success:f!==null,walletProxyIsLoading:g,errorMessage:h,isCancellable:o?.isCancellable,onSign:async()=>{S(!0),c("");try{let a=await D();C(a),S(!1),setTimeout((()=>{x(a)}),$)}catch(a){console.error(a);let T=a instanceof z&&a.code===k.MISSING_MFA_ENROLLMENT?a.message:"An error has occurred, please try again.";c(T),d(new b(new E(T,w.E32603_DEFAULT_INTERNAL_ERROR.eipCode))),S(!1)}},onCancel:()=>x(null),onClose:()=>x(f)})}};let ae=p.div`
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
`,se=p.p`
  && {
    margin: 0;
    width: 100%;
    text-align: center;
    color: var(--privy-color-error-dark);
    font-size: 14px;
    line-height: 22px;
  }
`,ie=p(J)`
  margin-top: 0;
`,_=p(K)`
  margin-top: 0;
`;export{ye as SignRequestScreen,te as SignRequestView,ye as default};
