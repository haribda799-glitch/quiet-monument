import{dh as c,de as e}from"./index-DOzgZyN6.js";import{c as r}from"./KeeperAuthProvider-BDSSsoHf.js";import{b as p}from"./ModalHeader-DKqCtraU-DGjMsdNV.js";import{e as f}from"./ErrorMessage-D8VaAP5m-CtOnwzkD.js";import{r as x}from"./LabelXs-oqZNqbm_-BNfWHGs2.js";import{p as h}from"./Address-TaaqlHC--Bg7VwwDM.js";import{d as g}from"./shared-FM0rljBt-CO__ajhZ.js";import{C as j}from"./check-LnMAu1Gn.js";import{C as u}from"./copy-D4uUWFrr.js";let v=r(g)`
  && {
    padding: 0.75rem;
    height: 56px;
  }
`,y=r.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
`,C=r.div`
  display: flex;
  flex-direction: column;
  gap: 0;
`,b=r.div`
  font-size: 12px;
  line-height: 1rem;
  color: var(--privy-color-foreground-3);
`,w=r(x)`
  text-align: left;
  margin-bottom: 0.5rem;
`,z=r(f)`
  margin-top: 0.25rem;
`,E=r(p)`
  && {
    gap: 0.375rem;
    font-size: 14px;
  }
`;const S=({errMsg:t,balance:s,address:n,className:m,title:a,showCopyButton:d=!1})=>{let[o,l]=c.useState(!1);return c.useEffect((()=>{if(o){let i=setTimeout((()=>l(!1)),3e3);return()=>clearTimeout(i)}}),[o]),e.jsxs("div",{children:[a&&e.jsx(w,{children:a}),e.jsx(v,{className:m,$state:t?"error":void 0,children:e.jsxs(y,{children:[e.jsxs(C,{children:[e.jsx(h,{address:n,showCopyIcon:!1}),s!==void 0&&e.jsx(b,{children:s})]}),d&&e.jsx(E,{onClick:function(i){i.stopPropagation(),navigator.clipboard.writeText(n).then((()=>l(!0))).catch(console.error)},size:"sm",children:e.jsxs(e.Fragment,o?{children:["Copied",e.jsx(j,{size:14})]}:{children:["Copy",e.jsx(u,{size:14})]})})]})}),t&&e.jsx(z,{children:t})]})};export{S as j};
