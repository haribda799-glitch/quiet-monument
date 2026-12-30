import{dh as i,de as a}from"./index-DOzgZyN6.js";import{b as V,ac as z,af as d,ag as E,ah as T,ai as U,aj as L,ak as u,c as m}from"./KeeperAuthProvider-BDSSsoHf.js";import{a as R,n as q}from"./ModalHeader-DKqCtraU-DGjMsdNV.js";import{r as B}from"./PhoneCountryDropdown-ByTf_otu-Dsiw53cN.js";import{n as D}from"./Chip-CZKIKt9K-DsftVoeG.js";const H=i.forwardRef(((e,v)=>{let w=V(),[y,C]=i.useState(!1),{accountType:k}=z(),[n,p]=i.useState(""),[r,$]=i.useState(e.defaultCountry??w?.intl.defaultCountry??"US"),j=d(n,r),s=E(r),S=T(r),N=U(r),h=!j,[g,x]=i.useState(!1),P=N.length,b=o=>{let t=o.target.value;$(t),p(""),e.onChange&&e.onChange({rawPhoneNumber:n,qualifiedPhoneNumber:u(n,t),countryCode:t,isValid:d(n,r)})},f=(o,t)=>{try{let l=o.replace(/\D/g,"")===n.replace(/\D/g,"")?o:s.input(o);p(l),e.onChange&&e.onChange({rawPhoneNumber:l,qualifiedPhoneNumber:u(o,t),countryCode:t,isValid:d(o,t)})}catch(l){console.error("Error processing phone number:",l)}},c=()=>{x(!0);let o=u(n,r);e.onSubmit({rawPhoneNumber:n,qualifiedPhoneNumber:o,countryCode:r,isValid:d(n,r)}).finally((()=>x(!1)))};return i.useEffect((()=>{if(e.defaultValue){let o=L(e.defaultValue);s.reset(),b({target:{value:o.countryCode}}),f(o.phone,o.countryCode)}}),[e.defaultValue]),a.jsxs(a.Fragment,{children:[a.jsx(I,{children:a.jsxs(F,{$callingCodeLength:P,$stacked:e.stacked,children:[a.jsx(B,{value:r,onChange:b}),a.jsx("input",{ref:v,id:"phone-number-input",className:"login-method-button",type:"tel",placeholder:S,onFocus:()=>C(!0),onChange:o=>{f(o.target.value,r)},onKeyUp:o=>{o.key==="Enter"&&c()},value:n,autoComplete:"tel"}),k!=="phone"||y||e.hideRecent?e.stacked||e.noIncludeSubmitButton?a.jsx("span",{}):a.jsx(R,{isSubmitting:g,onClick:c,disabled:h,children:"Submit"}):a.jsx(D,{color:"gray",children:"Recent"})]})}),e.stacked&&!e.noIncludeSubmitButton?a.jsx(q,{loading:g,loadingText:null,onClick:c,disabled:h,children:"Submit"}):null]})}));let I=m.div`
  width: 100%;
`,F=m.label`
  --country-code-dropdown-width: calc(54px + calc(12 * ${e=>e.$callingCodeLength}px));
  --phone-input-extra-padding-left: calc(12px + calc(3 * ${e=>e.$callingCodeLength}px));
  display: block;
  position: relative;
  width: 100%;

  /* Tablet and Up */
  @media (min-width: 441px) {
    --country-code-dropdown-width: calc(52px + calc(10 * ${e=>e.$callingCodeLength}px));
  }

  && > select {
    font-size: 16px;
    height: 24px;
    position: absolute;
    margin: 13px calc(var(--country-code-dropdown-width) / 4);
    line-height: 24px;
    width: var(--country-code-dropdown-width);
    background-color: var(--privy-color-background);
    background-size: auto;
    background-position-x: right;
    cursor: pointer;

    /* Tablet and Up */
    @media (min-width: 441px) {
      font-size: 14px;
      width: var(--country-code-dropdown-width);
    }

    :focus {
      outline: none;
      box-shadow: none;
    }
  }

  && > input {
    font-size: 16px;
    line-height: 24px;
    color: var(--privy-color-foreground);

    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;

    padding: 12px 88px 12px
      calc(var(--country-code-dropdown-width) + var(--phone-input-extra-padding-left));
    padding-right: ${e=>e.$stacked?"16px":"88px"};
    flex-grow: 1;
    background: var(--privy-color-background);
    border: 1px solid var(--privy-color-foreground-4);
    border-radius: var(--privy-border-radius-md);
    width: 100%;

    :focus {
      outline: none;
      border-color: var(--privy-color-accent);
    }

    :autofill,
    :-webkit-autofill {
      background: var(--privy-color-background);
    }

    /* Tablet and Up */
    @media (min-width: 441px) {
      font-size: 14px;
      padding-right: 78px;
    }
  }

  && > :last-child {
    right: 16px;
    position: absolute;
    top: 50%;
    transform: translate(0, -50%);
  }

  && > button:last-child {
    right: 0;
    line-height: 24px;
    padding: 13px 17px;

    :focus {
      outline: none;
      border-color: var(--privy-color-accent);
    }
  }

  && > input::placeholder {
    color: var(--privy-color-foreground-3);
  }
`;export{H as v};
