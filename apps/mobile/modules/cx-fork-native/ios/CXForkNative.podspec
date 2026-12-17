Pod::Spec.new do |s|
  s.name           = 'CXForkNative'
  s.version        = '1.0.0'
  s.summary        = 'Native helpers for the CX Code fork.'
  s.description    = 'Background time for answers given from a notification.'
  s.author         = 'CX Ventures'
  s.homepage       = 'https://github.com/cxrobx/t3code'
  s.platforms      = { :ios => '18.0' }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoNotifications'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.{h,m,mm,swift}'
end
