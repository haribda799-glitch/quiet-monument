import{dh as y,de as e}from"./index-DOzgZyN6.js";import{F as C}from"./ExclamationTriangleIcon-DKVL9S1h.js";import{F as R}from"./LockClosedIcon-Dg1SQrH2.js";import{s as U,d as k,l as I,am as v,b0 as w,F as P,c as W}from"./KeeperAuthProvider-BDSSsoHf.js";import{p as x,v as g,h as j}from"./ModalHeader-DKqCtraU-DGjMsdNV.js";import{r as A}from"./Subtitle-CV-2yKE4-Dggcuyce.js";import{e as b}from"./Title-BnzYV3Is-BizSItTV.js";import"./index-BbP3371Q.js";import"./index-OUawxo1V.js";const M=W.div`
  && {
    border-width: 4px;
  }

  display: flex;
  justify-content: center;
  align-items: center;
  padding: 1rem;
  aspect-ratio: 1;
  border-style: solid;
  border-color: ${t=>t.$color??"var(--privy-color-accent)"};
  border-radius: 50%;
`,G={component:()=>{let{user:t}=U(),{client:S,walletProxy:m,refreshSessionAndUser:E,closePrivyModal:s}=k(),r=I(),{entropyId:u,entropyIdVerifier:F}=r.data?.recoverWallet??{},[a,f]=y.useState(!1),[i,T]=y.useState(null),[l,h]=y.useState(null);function n(){if(!a){if(l)return r.data?.setWalletPassword?.onFailure(l),void s();if(!i)return r.data?.setWalletPassword?.onFailure(Error("User exited set recovery flow")),void s()}}r.onUserCloseViaDialogOrKeybindRef.current=n;let $=!(!a&&!i);return e.jsxs(e.Fragment,l?{children:[e.jsx(x,{onClose:n},"header"),e.jsx(M,{$color:"var(--privy-color-error)",style:{alignSelf:"center"},children:e.jsx(C,{height:38,width:38,stroke:"var(--privy-color-error)"})}),e.jsx(b,{style:{marginTop:"0.5rem"},children:"Something went wrong"}),e.jsx(v,{style:{minHeight:"2rem"}}),e.jsx(g,{onClick:()=>h(null),children:"Try again"}),e.jsx(j,{})]}:{children:[e.jsx(x,{onClose:n},"header"),e.jsx(R,{style:{width:"3rem",height:"3rem",alignSelf:"center"}}),e.jsx(b,{style:{marginTop:"0.5rem"},children:"Automatically secure your account"}),e.jsx(A,{style:{marginTop:"1rem"},children:"When you log into a new device, you’ll only need to authenticate to access your account. Never get logged out if you forget your password."}),e.jsx(v,{style:{minHeight:"2rem"}}),e.jsx(g,{loading:a,disabled:$,onClick:()=>(async function(){f(!0);try{let o=await S.getAccessToken(),c=w(t,u);if(!o||!m||!c)return;if(!(await m.setRecovery({accessToken:o,entropyId:u,entropyIdVerifier:F,existingRecoveryMethod:c.recoveryMethod,recoveryMethod:"privy"})).entropyId)throw Error("Unable to set recovery on wallet");let d=await E();if(!d)throw Error("Unable to set recovery on wallet");let p=w(d,c.address);if(!p)throw Error("Unabled to set recovery on wallet");T(!!d),setTimeout((()=>{r.data?.setWalletPassword?.onSuccess(p),s()}),P)}catch(o){h(o)}finally{f(!1)}})(),children:i?"Success":"Confirm"}),e.jsx(j,{})]})}};export{G as SetAutomaticRecoveryScreen,G as default};
