import{dh as a,de as e}from"./index-DOzgZyN6.js";import{F as E}from"./ShieldCheckIcon-Duk5GwBw.js";import{s as I,d as T,l as _,b0 as F,b1 as U,aJ as W,c as h,a9 as N}from"./KeeperAuthProvider-BDSSsoHf.js";import{n as O}from"./ModalHeader-DKqCtraU-DGjMsdNV.js";import{l as V}from"./Layouts-CaU-iybi-BFcoQtyI.js";import{g as H,h as z,y as B,w as D,k as J}from"./shared-DHCXBpBN-C9n8tDOh.js";import{w as s}from"./Screen-BOFfbWHK-CGvkt1Gh.js";import"./index-BbP3371Q.js";import"./index-OUawxo1V.js";import"./index-CWARkn2w-DPnDd5N1.js";const ae={component:()=>{let[o,u]=a.useState(!0),{authenticated:p,user:g}=I(),{walletProxy:y,closePrivyModal:m,createAnalyticsEvent:v,client:j}=T(),{navigate:b,data:k,onUserCloseViaDialogOrKeybindRef:A}=_(),[l,C]=a.useState(void 0),[x,n]=a.useState(""),[d,f]=a.useState(!1),{entropyId:c,entropyIdVerifier:S,onCompleteNavigateTo:w,onSuccess:P,onFailure:R}=k.recoverWallet,i=(r="User exited before their wallet could be recovered")=>{m({shouldCallAuthOnSuccess:!1}),R(typeof r=="string"?new W(r):r)};return A.current=i,a.useEffect((()=>{if(!p)return i("User must be authenticated and have a Privy wallet before it can be recovered")}),[p]),e.jsxs(s,{children:[e.jsx(s.Header,{icon:E,title:"Enter your password",subtitle:"Please provision your account on this new device. To continue, enter your recovery password.",showClose:!0,onClose:i}),e.jsx(s.Body,{children:e.jsx(K,{children:e.jsxs("div",{children:[e.jsxs(H,{children:[e.jsx(z,{type:o?"password":"text",onChange:r=>(t=>{t&&C(t)})(r.target.value),disabled:d,style:{paddingRight:"2.3rem"}}),e.jsx(B,{style:{right:"0.75rem"},children:o?e.jsx(D,{onClick:()=>u(!1)}):e.jsx(J,{onClick:()=>u(!0)})})]}),!!x&&e.jsx(M,{children:x})]})})}),e.jsxs(s.Footer,{children:[e.jsx(s.HelpText,{children:e.jsxs(V,{children:[e.jsx("h4",{children:"Why is this necessary?"}),e.jsx("p",{children:"You previously set a password for this wallet. This helps ensure only you can access it"})]})}),e.jsx(s.Actions,{children:e.jsx(Y,{loading:d||!y,disabled:!l,onClick:async()=>{f(!0);let r=await j.getAccessToken(),t=F(g,c);if(!r||!t||l===null)return i("User must be authenticated and have a Privy wallet before it can be recovered");try{v({eventName:"embedded_wallet_recovery_started",payload:{walletAddress:t.address}}),await y?.recover({accessToken:r,entropyId:c,entropyIdVerifier:S,recoveryPassword:l}),n(""),w?b(w):m({shouldCallAuthOnSuccess:!1}),P?.(t),v({eventName:"embedded_wallet_recovery_completed",payload:{walletAddress:t.address}})}catch($){U($)?n("Invalid recovery password, please try again."):n("An error has occurred, please try again.")}finally{f(!1)}},$hideAnimations:!c&&d,children:"Recover your account"})}),e.jsx(s.Watermark,{})]})]})}};let K=h.div`
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
`,M=h.div`
  line-height: 20px;
  height: 20px;
  font-size: 13px;
  color: var(--privy-color-error);
  text-align: left;
  margin-top: 0.5rem;
`,Y=h(O)`
  ${({$hideAnimations:o})=>o&&N`
      && {
        /* Remove animations because the recoverWallet task on the iframe partially
           blocks the renderer, so the animation stutters and doesn't look good */
        transition: none;
      }
    `}
`;export{ae as PasswordRecoveryScreen,ae as default};
