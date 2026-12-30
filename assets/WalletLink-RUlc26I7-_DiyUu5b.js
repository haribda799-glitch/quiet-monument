import{de as t}from"./index-DOzgZyN6.js";import{r as j,M as $,c as s}from"./KeeperAuthProvider-BDSSsoHf.js";import{l as g,m as a,o as d,c as m}from"./ethers-C0vH6w6I-DpmWQNEY.js";import{r as k}from"./getFormattedUsdFromLamports-De3U9GlO-C446pzMl.js";import{t as y}from"./transaction-BNTP-bFm-CrebgH-D.js";const P=({weiQuantities:e,tokenPrice:n,tokenSymbol:o})=>{let i=a(e),r=n?d(i,n):void 0,l=m(i,o);return t.jsx(c,{children:r||l})},D=({weiQuantities:e,tokenPrice:n,tokenSymbol:o})=>{let i=a(e),r=n?d(i,n):void 0,l=m(i,o);return t.jsx(c,{children:r?t.jsxs(t.Fragment,{children:[t.jsx(S,{children:"USD"}),r==="<$0.01"?t.jsxs(h,{children:[t.jsx(p,{children:"<"}),"$0.01"]}):r]}):l})},F=({quantities:e,tokenPrice:n,tokenSymbol:o="SOL",tokenDecimals:i=9})=>{let r=e.reduce(((f,u)=>f+u),0n),l=n&&o==="SOL"&&i===9?k(r,n):void 0,x=o==="SOL"&&i===9?y(r):`${j(r,i)} ${o}`;return t.jsx(c,{children:l?t.jsx(t.Fragment,{children:l==="<$0.01"?t.jsxs(h,{children:[t.jsx(p,{children:"<"}),"$0.01"]}):l}):x})};let c=s.span`
  font-size: 14px;
  line-height: 140%;
  display: flex;
  gap: 4px;
  align-items: center;
`,S=s.span`
  font-size: 12px;
  line-height: 12px;
  color: var(--privy-color-foreground-3);
`,p=s.span`
  font-size: 10px;
`,h=s.span`
  display: flex;
  align-items: center;
`;function v(e,n){return`https://explorer.solana.com/account/${e}?chain=${n}`}const I=e=>t.jsx(b,{href:e.chainType==="ethereum"?g(e.chainId,e.walletAddress):v(e.walletAddress,e.chainId),target:"_blank",children:$(e.walletAddress)});let b=s.a`
  &:hover {
    text-decoration: underline;
  }
`;export{I as S,F as f,D as h,P as p};
