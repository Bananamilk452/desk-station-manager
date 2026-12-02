// 공용 컴포넌트(버튼, 다이얼로그, 토스트, 폼)는 1단계(T1.50)에서 추가한다.

/** 조건부 className 결합 */
export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}
