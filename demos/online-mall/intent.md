# 商家工作台

## [merchant.login.invalid] 非法手机号
- target: web
- route: /merchant/login

在商家登录页 /merchant/login 的“邮箱或手机号”输入框填写 123，在“密码”输入框填写 DemoPass123，点击“登录”。页面必须逐字出现 "11 位手机号"，不得发送网络请求。
